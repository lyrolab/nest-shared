import { Logger, ServiceUnavailableException } from "@nestjs/common"
import * as crypto from "crypto"
import * as http from "http"
import { SIGNING_KEYS_UNAVAILABLE } from "../auth.constants"
import { JwksSigningKeys } from "./jwks-signing-keys"

const SECOND = 1000
const MINUTE = 60 * SECOND
const TIMEOUT_MS = 300

type Jwk = crypto.JsonWebKey & { kid: string; use: string; alg: string }

const newKey = (kid: string): Jwk => ({
  ...crypto
    .generateKeyPairSync("rsa", { modulusLength: 2048 })
    .publicKey.export({ format: "jwk" }),
  kid,
  use: "sig",
  alg: "RS256",
})

const pemOf = (jwk: Jwk) =>
  crypto
    .createPublicKey({ key: jwk, format: "jwk" })
    .export({ format: "pem", type: "spki" })

const KEY = newKey("key")
const NEW_KEY = newKey("new-key")
const OTHER_KEY = newKey("other-key")

class TestIdp {
  status = 200
  delayMs = 0
  stalls = false
  body?: string
  location?: string
  requests = 0
  closed?: Promise<unknown>

  private readonly server = http.createServer((_req, res) => {
    this.requests++
    this.closed = new Promise((resolve) => res.on("close", resolve))
    const { status, body = JSON.stringify({ keys: this.keys }) } = this
    setTimeout(() => {
      res.writeHead(status, {
        "content-type": "application/json",
        ...(this.location && { location: this.location }),
      })
      if (this.stalls) res.write(body.slice(0, -1))
      else res.end(body)
    }, this.delayMs)
  })

  constructor(public keys: Jwk[]) {}

  async start() {
    await new Promise<void>((resolve) =>
      this.server.listen(0, "127.0.0.1", resolve),
    )
    return this
  }

  get jwksUri() {
    const address = this.server.address()
    const port = typeof address === "object" && address ? address.port : 0
    return `http://127.0.0.1:${port}/certs`
  }

  stop() {
    const stopped = new Promise((resolve) => this.server.close(resolve))
    this.server.closeAllConnections()
    return stopped
  }
}

describe("JwksSigningKeys", () => {
  let idp: TestIdp
  let other: TestIdp
  let keys: JwksSigningKeys
  let elapsed: number
  let warn: jest.SpyInstance

  beforeEach(async () => {
    elapsed = 0
    const now = performance.now.bind(performance)
    jest.spyOn(performance, "now").mockImplementation(() => now() + elapsed)
    warn = jest.spyOn(Logger.prototype, "warn").mockImplementation()
    idp = await new TestIdp([KEY]).start()
    other = await new TestIdp([OTHER_KEY]).start()
    keys = new JwksSigningKeys(TIMEOUT_MS)
  })

  afterEach(async () => {
    jest.restoreAllMocks()
    await idp.stop()
    await other.stop()
  })

  const wait = (ms: number) => {
    elapsed += ms
  }
  const find = (kid?: string | null) => keys.find(idp.jwksUri, kid)
  const expectUnavailable = async (found: Promise<unknown>) => {
    const error = await found.then(
      () => null,
      (reason: unknown) => reason,
    )
    expect(error).toBeInstanceOf(ServiceUnavailableException)
    expect((error as ServiceUnavailableException).getResponse()).toMatchObject({
      statusCode: 503,
      code: SIGNING_KEYS_UNAVAILABLE,
    })
  }

  it("returns the key, and keeps it for 10 minutes", async () => {
    await expect(find("key")).resolves.toBe(pemOf(KEY))
    wait(9 * MINUTE)
    await find("key")
    expect(idp.requests).toBe(1)
    wait(MINUTE)
    await find("key")
    expect(idp.requests).toBe(2)
  })

  it("reads again 10 minutes after the last read was sent, not answered", async () => {
    idp.delayMs = TIMEOUT_MS / 3
    const found = find("key")
    wait(MINUTE)
    await found

    wait(9 * MINUTE)
    await find("key")
    expect(idp.requests).toBe(2)
  })

  it("waits for a provider that answers just in time", async () => {
    idp.delayMs = TIMEOUT_MS / 2

    await expect(find("key")).resolves.toBe(pemOf(KEY))
  })

  describe("while the list can't be read", () => {
    it.each<[string, () => unknown]>([
      ["an error", () => (idp.status = 500)],
      ["no answer in time", () => (idp.delayMs = 5 * TIMEOUT_MS)],
      ["an answer that stops halfway", () => (idp.stalls = true)],
      ["a removed address", () => (idp.status = 404)],
      ["no list", () => (idp.body = "{}")],
      ["something else than a list", () => (idp.body = '{"keys":"x"}')],
      ["a list of something else", () => (idp.body = '{"keys":[null]}')],
      ["a page that is not JSON", () => (idp.body = "<html>")],
      ["an empty answer", () => (idp.body = "")],
      [
        "a redirect to another list",
        () => {
          idp.status = 302
          idp.location = other.jwksUri
        },
      ],
      [
        "an answer that is too large",
        () =>
          (idp.body = JSON.stringify({
            keys: [OTHER_KEY],
            x: "x".repeat(256 * 1024),
          })),
      ],
      [
        "too many keys",
        () => (idp.body = JSON.stringify({ keys: Array(101).fill(OTHER_KEY) })),
      ],
    ])("keeps the last known keys after %s", async (_case, fail) => {
      await find("key")
      fail()
      wait(11 * MINUTE)

      await expect(find("key")).resolves.toBe(pemOf(KEY))
      expect(idp.requests).toBe(2)
    })

    it.each<[string, () => unknown]>([
      [
        "a redirect, without following it",
        () => {
          idp.status = 302
          idp.location = other.jwksUri
        },
      ],
      ["an error", () => (idp.status = 500)],
      [
        "an answer that is too large",
        () => (idp.body = "x".repeat(300 * 1024)),
      ],
    ])("closes the connection of %s", async (_case, fail) => {
      idp.stalls = true
      fail()
      const patient = new JwksSigningKeys(MINUTE)

      await expectUnavailable(patient.find(idp.jwksUri, "other-key"))
      await idp.closed
      expect(other.requests).toBe(0)
    })

    it("stops waiting for the rest of an answer when fetch loses its signal", async () => {
      idp.stalls = true
      const { fetch } = globalThis
      jest
        .spyOn(globalThis, "fetch")
        .mockImplementation((url, init) =>
          fetch(url, { ...init, signal: undefined }),
        )

      await expectUnavailable(find("key"))
      expect(warn.mock.calls).toEqual([
        [
          `Signing keys unavailable from ${idp.jwksUri}: The operation was aborted due to timeout`,
        ],
      ])
      await idp.closed
    })

    it("logs the address and the reason", async () => {
      const { jwksUri } = idp
      await idp.stop()

      await expectUnavailable(keys.find(jwksUri, "key"))
      expect(warn.mock.calls).toEqual([
        [
          `Signing keys unavailable from ${jwksUri}: fetch failed (ECONNREFUSED)`,
        ],
      ])
    })

    it("answers 503 for a known key an hour after the last read", async () => {
      await find("key")
      idp.status = 500
      wait(59 * MINUTE)
      await expect(find("key")).resolves.toBe(pemOf(KEY))
      wait(MINUTE)

      await expectUnavailable(find("key"))
    })

    it("answers 503 when it knows no key yet, and works once the provider is back", async () => {
      idp.status = 500
      await expectUnavailable(find("key"))

      idp.status = 200
      wait(5 * SECOND)
      await expect(find("key")).resolves.toBe(pemOf(KEY))
    })

    it("answers 503 for a key it doesn't know, and finds it once the provider is back", async () => {
      await find("key")
      idp.keys = [NEW_KEY]
      idp.status = 500
      wait(MINUTE)
      await expectUnavailable(find("new-key"))

      idp.status = 200
      wait(5 * SECOND)
      await expect(find("new-key")).resolves.toBe(pemOf(NEW_KEY))
    })

    it("reads once per pause, however many people wait", async () => {
      idp.status = 500
      const people = () => Array.from({ length: 50 }, () => find("key"))

      await Promise.all(people().map(expectUnavailable))
      await Promise.all(people().map(expectUnavailable))
      expect(idp.requests).toBe(1)
      wait(5 * SECOND)
      await Promise.all(people().map(expectUnavailable))
      expect(idp.requests).toBe(2)
    })
  })

  describe("when the provider answers without a signing key", () => {
    it.each([
      ["an empty list", '{"keys":[]}'],
      [
        "only an encryption key",
        JSON.stringify({ keys: [{ ...KEY, use: "enc" }] }),
      ],
    ])("stops accepting the known keys after %s", async (_case, body) => {
      await find("key")
      idp.body = body
      wait(9 * MINUTE)
      await expect(find("key")).resolves.toBe(pemOf(KEY))
      wait(MINUTE)

      await expectUnavailable(find("key"))
      await expectUnavailable(find("key"))
    })

    it("tells the keys that are gone from those that are back with the next list", async () => {
      idp.keys = [KEY, NEW_KEY]
      await find("key")
      idp.body = '{"keys":[]}'
      wait(10 * MINUTE)
      await expectUnavailable(find("key"))

      idp.body = JSON.stringify({ keys: [NEW_KEY] })
      wait(5 * SECOND)
      await expect(find("new-key")).resolves.toBe(pemOf(NEW_KEY))
      await expect(find("key")).resolves.toBeNull()
    })
  })

  it("stops accepting a removed key after 10 minutes, and other keys keep working", async () => {
    await find("key")
    idp.keys = [NEW_KEY]
    wait(9 * MINUTE)
    await expect(find("key")).resolves.toBe(pemOf(KEY))
    wait(MINUTE)

    await expect(find("key")).resolves.toBeNull()
    await expect(find("new-key")).resolves.toBe(pemOf(NEW_KEY))
  })

  it("stops accepting a removed key as soon as the list is read again", async () => {
    await find("key")
    idp.keys = [NEW_KEY]
    wait(MINUTE)
    await find("new-key")

    await expect(find("key")).resolves.toBeNull()
  })

  it("stops accepting a removed key within the pause once the provider is back", async () => {
    await find("key")
    idp.keys = [NEW_KEY]
    idp.status = 500
    wait(30 * MINUTE)
    await expect(find("key")).resolves.toBe(pemOf(KEY))

    idp.status = 200
    wait(5 * SECOND)
    await expect(find("key")).resolves.toBeNull()
  })

  describe("for tokens that name a removed key", () => {
    beforeEach(async () => {
      await find("key")
      idp.keys = [NEW_KEY]
      wait(10 * MINUTE)
      await find("new-key")
    })

    it("refuses all of them, also during a pause and while a read runs", async () => {
      const people = () =>
        Promise.all(Array.from({ length: 50 }, () => find("key")))
      const refused = Array(50).fill(null)

      await expect(people()).resolves.toEqual(refused)
      for (let round = 0; round < 3; round++) {
        wait(5 * SECOND)
        await expect(people()).resolves.toEqual(refused)
      }
      expect(idp.requests).toBe(5)
    })

    it("accepts the key when the provider lists it again", async () => {
      idp.keys = [KEY, NEW_KEY]
      wait(5 * SECOND)
      await expect(find("key")).resolves.toBe(pemOf(KEY))

      idp.status = 500
      wait(61 * MINUTE)
      await expectUnavailable(find("key"))
    })

    it("stops telling them apart an hour after the last list", async () => {
      idp.status = 500
      wait(59 * MINUTE)
      await expect(find("key")).resolves.toBeNull()
      wait(MINUTE)

      await expectUnavailable(find("key"))
    })

    describe("with many names", () => {
      const names = (prefix: string, count: number) =>
        Array.from({ length: count }, (_, index) => `${prefix}-${index}`)
      const listOnly = async (kids: string[]) => {
        idp.keys = kids.map((kid) => ({ ...OTHER_KEY, kid }))
        wait(5 * SECOND)
        await expect(find(kids[0])).resolves.toBe(pemOf(OTHER_KEY))
      }

      it("remembers the last 100", async () => {
        await listOnly(names("a", 100))
        await expect(find("key")).resolves.toBeNull()
        await listOnly(names("b", 100))

        await expect(find("a-0")).resolves.toBeNull()
        await expectUnavailable(find("key"))
      })

      it("counts a name that came back from its last removal", async () => {
        await listOnly(["x"])
        await listOnly(["key"])
        await listOnly(names("a", 98))
        await listOnly(["z"])

        await expect(find("key")).resolves.toBeNull()
        await expectUnavailable(find("new-key"))
      })
    })
  })

  describe("for tokens that name unknown keys", () => {
    const strangers = (count: number) =>
      Array.from({ length: count }, (_, index) => find(`stranger-${index}`))

    it("shares one read between all of them", async () => {
      await find("key")
      wait(5 * SECOND)

      const [first, ...joined] = strangers(200)
      await expect(first).resolves.toBeNull()
      await Promise.all(joined.map(expectUnavailable))
      expect(idp.requests).toBe(2)
    })

    it("answers 503, not a refusal, for a key published while a read runs", async () => {
      const stranger = find("stranger")
      idp.body = JSON.stringify({ keys: [KEY] })
      idp.keys = [KEY, NEW_KEY]
      await expectUnavailable(find("new-key"))
      await expect(stranger).resolves.toBeNull()

      idp.body = undefined
      wait(5 * SECOND)
      await expect(find("new-key")).resolves.toBe(pemOf(NEW_KEY))
    })

    it("answers 503 without a read during the pause", async () => {
      await find("key")
      wait(5 * SECOND)
      await expect(find("stranger")).resolves.toBeNull()

      await expectUnavailable(find("stranger"))
      expect(idp.requests).toBe(2)
    })

    it("leaves a known key working", async () => {
      await find("key")
      wait(5 * SECOND)
      await Promise.allSettled(strangers(200))

      await expect(find("key")).resolves.toBe(pemOf(KEY))
    })

    it("leaves a new key working after the pause at the latest", async () => {
      await find("key")
      wait(5 * SECOND)
      await Promise.allSettled(strangers(200))
      idp.keys = [KEY, NEW_KEY]
      await expectUnavailable(find("new-key"))
      wait(5 * SECOND)

      const flood = Promise.allSettled(strangers(200))
      const found = await find("new-key")
      await flood
      expect(found).toBe(pemOf(NEW_KEY))
    })

    it("serves a person and strangers from the same first read", async () => {
      const flood = Promise.allSettled(strangers(200))
      const found = await find("key")
      await flood

      expect(found).toBe(pemOf(KEY))
      expect(idp.requests).toBe(1)
    })
  })

  it("keeps one provider's trouble away from another", async () => {
    idp.delayMs = 5 * TIMEOUT_MS
    const broken = expectUnavailable(find("key"))
    const startedAt = Date.now()
    await expect(keys.find(other.jwksUri, "other-key")).resolves.toBe(
      pemOf(OTHER_KEY),
    )
    expect(Date.now() - startedAt).toBeLessThan(TIMEOUT_MS)
    await broken
  })

  it.each([undefined, null])(
    "uses the only key for a token that names %s, and none of several",
    async (kid) => {
      await expect(find(kid)).resolves.toBe(pemOf(KEY))
      idp.keys = [KEY, NEW_KEY]
      wait(10 * MINUTE)

      await expect(find(kid)).resolves.toBeNull()
    },
  )

  it("remembers the 500 addresses used last", async () => {
    const address = (index: number) => `${idp.jwksUri}?${index}`
    for (let index = 0; index < 500; index++) {
      await keys.find(address(index), "key")
    }
    await keys.find(address(0), "key")
    expect(idp.requests).toBe(500)

    await keys.find(address(500), "key")
    await keys.find(address(0), "key")
    expect(idp.requests).toBe(501)
    await keys.find(address(1), "key")
    expect(idp.requests).toBe(502)
  })
})
