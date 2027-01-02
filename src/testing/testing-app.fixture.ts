import { Inject, Injectable, Scope } from "@nestjs/common"
import { EventEmitter2, OnEvent } from "@nestjs/event-emitter"

export const PAYMENT_CLIENT = "PAYMENT_CLIENT"
export type PaymentClient = { charge: (amount: number) => Promise<string> }

export class OrderRepository {
  connection = "real"

  get url(): string {
    throw new Error("accessors of a mock must not run")
  }

  save(id: string): Promise<void> {
    throw new Error(`methods of a mock must not run: ${id}`)
  }
}

@Injectable()
export class OrderService {
  constructor(
    @Inject(OrderRepository) readonly repository: OrderRepository,
    @Inject(PAYMENT_CLIENT) readonly payments: PaymentClient,
    @Inject(EventEmitter2) readonly events: EventEmitter2,
  ) {}

  create(id: string) {
    this.events.emit("order.created", id)
  }
}

export const later = () => new Promise((resolve) => setTimeout(resolve, 10))

@Injectable()
export class OrderListener {
  readonly handled: string[] = []

  constructor(@Inject(EventEmitter2) private readonly events: EventEmitter2) {}

  @OnEvent("order.created")
  async onCreated(id: string) {
    await later()
    this.handled.push(`created ${id}`)
    this.events.emit("order.confirmed", id)
  }

  @OnEvent("order.confirmed", { prependListener: true })
  async onConfirmed(id: string) {
    await later()
    this.handled.push(`confirmed ${id}`)
  }

  @OnEvent("order.failed", { suppressErrors: false })
  async onFailed(id: string) {
    await later()
    throw new Error(`failed ${id}`)
  }
}

export const requestScopedHandled: string[] = []

@Injectable({ scope: Scope.REQUEST })
export class RequestScopedListener {
  @OnEvent("order.created")
  async onCreated(id: string) {
    await later()
    requestScopedHandled.push(id)
  }
}

@Injectable()
export class DeferredListener {
  readonly handled: string[] = []

  private async handle(name: string) {
    await later()
    this.handled.push(name)
  }

  @OnEvent("deferred", { async: true })
  onAsync() {
    return this.handle("async")
  }

  @OnEvent("deferred", { nextTick: true })
  onNextTick() {
    return this.handle("nextTick")
  }

  @OnEvent("deferred", { async: true, promisify: true })
  onPromisified() {
    return this.handle("promisify")
  }

  @OnEvent("deferred.failed", { async: true, suppressErrors: false })
  async onFailed() {
    await later()
    throw new Error("deferred")
  }

  @OnEvent("promisified.failed", {
    async: true,
    promisify: true,
    suppressErrors: false,
  })
  async onPromisifiedFailed() {
    await later()
    throw new Error("promisified")
  }
}

@Injectable({ scope: Scope.REQUEST })
export class DeferredRequestScopedListener {
  @OnEvent("deferred", { async: true })
  async onDeferred(id: string) {
    await later()
    requestScopedHandled.push(id)
  }
}
