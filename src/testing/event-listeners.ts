import { INestApplicationContext } from "@nestjs/common"
import { EventEmitter2, OnEvent } from "@nestjs/event-emitter"

type Listener = (...args: unknown[]) => unknown

type ListenerOptions = boolean | Parameters<typeof OnEvent>[1]

const runningListeners = new WeakMap<EventEmitter2, Set<Promise<unknown>>>()

const emittersOf = (context: INestApplicationContext) =>
  context.get(EventEmitter2, { strict: false, each: true })

/**
 * The listener as EventEmitter2 defers it for `async`, `nextTick` and `promisify`, which hides
 * its start and its end from the emission. `onRun` gets its result, or nothing when it throws.
 */
function deferListener(
  listener: Listener,
  options: ListenerOptions,
  onRun: (result?: unknown) => void,
): Listener {
  const emitter = new EventEmitter2()
  const observed: Listener = function (this: unknown, ...args) {
    let result: unknown
    try {
      result = listener.apply(this, args)
      return result
    } finally {
      onRun(result)
    }
  }
  const promisify =
    typeof options === "object" && options.promisify !== undefined
      ? options.promisify
      : // How EventEmitter2 decides, which it would do on `observed`.
        listener.constructor.name === "AsyncFunction"
  emitter.on(
    "event",
    observed,
    typeof options === "object" ? { ...options, promisify } : options,
  )
  return emitter.listeners("event")[0]
}

const isDeferred = (options: ListenerOptions): boolean =>
  typeof options === "object"
    ? Boolean(options.async || options.nextTick || options.promisify)
    : options !== undefined

const withoutDeferral = (options: ListenerOptions): ListenerOptions =>
  typeof options === "object"
    ? { ...options, async: false, nextTick: false, promisify: false }
    : undefined

function trackEmitter(emitter: EventEmitter2): void {
  const running = new Set<Promise<unknown>>()
  runningListeners.set(emitter, running)

  const track = (listener: Listener, options: ListenerOptions): Listener => {
    const trackRun = <T>(run: Promise<T>): Promise<T> => {
      const settled = run.finally(() => running.delete(settled))
      running.add(settled)
      return settled
    }

    const tracked: Listener = function (this: unknown, ...args) {
      if (!isDeferred(options)) {
        const result = listener.apply(this, args)
        return result instanceof Promise ? trackRun(result) : result
      }
      let complete: (result?: unknown) => void = () => undefined
      const result = deferListener(listener, options, (value) =>
        complete(value),
      ).apply(this, args)
      if (result instanceof Promise) return trackRun(result)
      void trackRun(new Promise<unknown>((resolve) => (complete = resolve)))
      return result
    }
    // EventEmitter2 compares this property when `off()` gets the original listener.
    return Object.assign(tracked, { listener })
  }

  const on = emitter.on.bind(emitter)
  const prependListener = emitter.prependListener.bind(emitter)
  emitter.on = (event, listener, options) =>
    on(event, track(listener, options), withoutDeferral(options))
  emitter.prependListener = (event, listener, options) =>
    prependListener(event, track(listener, options), withoutDeferral(options))
}

/** Nest registers `@OnEvent()` listeners through `on` and `prependListener` at `init()`. */
export function trackEventListeners(context: INestApplicationContext): void {
  for (const emitter of emittersOf(context)) {
    if (!(emitter instanceof EventEmitter2)) {
      throw new Error(
        "createTestingModule() always uses a real EventEmitter2: remove its mock, and spy on `emit` instead",
      )
    }
    if (!runningListeners.has(emitter)) trackEmitter(emitter)
  }
}

/**
 * Resolves once no event listener is running, including those started by other listeners.
 * Rejects with the error of a listener that fails while it waits.
 */
export async function waitForEventListeners(
  context: INestApplicationContext,
): Promise<void> {
  const errors: unknown[] = []
  const running = emittersOf(context).map((emitter) => {
    const listeners = runningListeners.get(emitter)
    if (!listeners) {
      throw new Error(
        "waitForEventListeners() needs a module built with createTestingModule()",
      )
    }
    return listeners
  })

  while (running.some((listeners) => listeners.size > 0)) {
    const results = await Promise.allSettled(
      running.flatMap((listeners) => [...listeners]),
    )
    for (const result of results) {
      if (result.status === "rejected") errors.push(result.reason)
    }
  }

  if (errors.length === 1) throw errors[0]
  if (errors.length > 1) {
    throw new AggregateError(errors, "Several event listeners failed")
  }
}
