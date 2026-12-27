import { Logger, ServiceUnavailableException } from "@nestjs/common"
import { JwksClient, SigningKey } from "jwks-rsa"
import { SIGNING_KEYS_UNAVAILABLE } from "../auth.constants"

const FRESH_MS = 10 * 60 * 1000
const USABLE_MS = 60 * 60 * 1000
const PAUSE_MS = 5 * 1000
const READ_TIMEOUT_MS = 5 * 1000
const MAX_KEY_SETS = 500
const MAX_KEYS = 100
const MAX_BYTES = 256 * 1024

type KeyName = string | null | undefined

interface KeySet {
  keys: SigningKey[]
  /** Names the provider stopped listing: a token that names one is refused, not unchecked. */
  dropped: string[]
  readAt: number
  pausedUntil: number
  reading: Promise<boolean> | null
}

/**
 * The signing keys of the identity providers, one set per JWKS address. A set is
 * read again after 10 minutes, or for a key it lacks. While the list can't be
 * read, its last known keys count for an hour after they were read.
 */
export class JwksSigningKeys {
  private readonly logger = new Logger(JwksSigningKeys.name)
  private readonly sets = new Map<string, KeySet>()

  constructor(private readonly timeoutMs = READ_TIMEOUT_MS) {}

  /**
   * The public key named `kid`, or null when the provider does not publish it.
   * Throws a 503 when that can't be told.
   */
  async find(jwksUri: string, kid: KeyName): Promise<string | null> {
    const set = this.setFor(jwksUri)
    const known = pick(set, kid, FRESH_MS)
    if (known !== undefined) return known
    const read = await this.refresh(jwksUri, set)
    const key = pick(set, kid, USABLE_MS)
    if (key !== undefined) return key
    if (read || isDropped(set, kid)) return null
    throw new ServiceUnavailableException({
      statusCode: 503,
      code: SIGNING_KEYS_UNAVAILABLE,
      message:
        "This sign-in can't be checked right now. Try again in a moment.",
    })
  }

  private setFor(jwksUri: string): KeySet {
    const set = this.sets.get(jwksUri) ?? {
      keys: [],
      dropped: [],
      readAt: -Infinity,
      pausedUntil: -Infinity,
      reading: null,
    }
    this.sets.delete(jwksUri)
    this.sets.set(jwksUri, set)
    if (this.sets.size > MAX_KEY_SETS) {
      this.sets.delete(this.sets.keys().next().value as string)
    }
    return set
  }

  /**
   * One read at a time, then a pause: tokens naming keys that don't exist share
   * it instead of each causing a read. True only for the caller whose read
   * brought a list: whoever joins it later may hold a key published after it
   * was sent.
   */
  private refresh(jwksUri: string, set: KeySet): Promise<boolean> {
    if (set.reading) return set.reading.then(() => false)
    const startedAt = performance.now()
    if (startedAt < set.pausedUntil) return Promise.resolve(false)
    set.reading = readSigningKeys(jwksUri, this.timeoutMs)
      .then((keys) => {
        if (keys.length === 0) {
          // The known names stay, to tell the next list what was dropped.
          set.readAt = -Infinity
          this.warn(jwksUri, "the list holds no signing key")
          return false
        }
        set.dropped = droppedNames(set, keys)
        set.keys = keys
        set.readAt = startedAt
        return true
      })
      .catch((error: Error) => {
        this.warn(jwksUri, reasonOf(error))
        return false
      })
      .finally(() => {
        set.pausedUntil = performance.now() + PAUSE_MS
        set.reading = null
      })
    return set.reading
  }

  private warn(jwksUri: string, reason: string) {
    this.logger.warn(`Signing keys unavailable from ${jwksUri}: ${reason}`)
  }
}

/** Undefined when the set is too old or lacks the key, null when a token that names no key could mean several. */
function pick(
  { keys, readAt }: KeySet,
  kid: KeyName,
  maxAgeMs: number,
): string | null | undefined {
  if (performance.now() - readAt >= maxAgeMs) return undefined
  if (kid === undefined || kid === null) {
    return keys.length > 1 ? null : keys[0]?.getPublicKey()
  }
  return keys.find((key) => key.kid === kid)?.getPublicKey()
}

function isDropped({ dropped, readAt }: KeySet, kid: KeyName): boolean {
  return (
    typeof kid === "string" &&
    performance.now() - readAt < USABLE_MS &&
    dropped.includes(kid)
  )
}

function droppedNames({ dropped, keys }: KeySet, listed: SigningKey[]) {
  const names = new Set([...dropped, ...keys.map(({ kid }) => kid)])
  listed.forEach(({ kid }) => names.delete(kid))
  return [...names].slice(-MAX_KEYS)
}

/** Node's fetch only says "fetch failed"; the reason is in its cause. */
function reasonOf({ message, cause }: Error): string {
  const { code } = (cause ?? {}) as { code?: string }
  return code ? `${message} (${code})` : message
}

/** Empty when the provider answers without a signing key; rejects when its list can't be read. */
async function readSigningKeys(
  jwksUri: string,
  timeoutMs: number,
): Promise<SigningKey[]> {
  const keys = await readKeyList(jwksUri, timeoutMs)
  return new JwksClient({
    jwksUri,
    cache: false,
    fetcher: () => Promise.resolve({ keys }),
  })
    .getSigningKeys()
    .catch(() => [])
}

async function readKeyList(
  jwksUri: string,
  timeoutMs: number,
): Promise<object[]> {
  const signal = AbortSignal.timeout(timeoutMs)
  const response = await fetch(jwksUri, { redirect: "manual", signal })
  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => undefined)
    throw new Error(`the address answered ${response.status}`)
  }
  const body: unknown = JSON.parse(await readText(response.body, signal))
  const keys = isObject(body) && "keys" in body ? body.keys : undefined
  if (!Array.isArray(keys) || !keys.every(isObject)) {
    throw new Error("the answer is not a key list")
  }
  if (keys.length > MAX_KEYS) throw new Error("the list is too long")
  return keys
}

async function readText(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): Promise<string> {
  const reader = body.getReader()
  const cancel = () => void reader.cancel().catch(() => undefined)
  // fetch can lose its signal to the garbage collector once the headers are in:
  // without this listener, the timeout would not end a body that stalls.
  signal.addEventListener("abort", cancel)
  try {
    const chunks: Uint8Array[] = []
    let bytes = 0
    for (;;) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) return Buffer.concat(chunks).toString("utf8")
      bytes += value.byteLength
      if (bytes > MAX_BYTES) throw new Error("the list is too large")
      chunks.push(value)
    }
  } finally {
    signal.removeEventListener("abort", cancel)
    cancel()
  }
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null
}
