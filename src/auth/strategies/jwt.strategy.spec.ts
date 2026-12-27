import * as crypto from "crypto"
import * as http from "http"
import * as jwt from "jsonwebtoken"
import { JwtStrategy } from "./jwt.strategy"
import {
  DynamicAuthOptions,
  StaticAuthOptions,
} from "../interfaces/auth-module-options.interface"

// Two independent "IdPs", each with its own RSA keypair served over a live JWKS
// endpoint — the same setup the BOA-29 spike proved, ported into jest.

interface Idp {
  kid: string
  publicKey: crypto.KeyObject
  privateKey: crypto.KeyObject
  jwk: crypto.JsonWebKey & { kid: string; use: string; alg: string }
}

const makeIdp = (kid: string): Idp => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
  })
  return {
    kid,
    publicKey,
    privateKey,
    jwk: {
      ...publicKey.export({ format: "jwk" }),
      kid,
      use: "sig",
      alg: "RS256",
    },
  }
}

const startJwks = (
  idp: Idp,
): Promise<{ server: http.Server; jwksUri: string }> =>
  new Promise((resolve) => {
    const server = http.createServer((_req, res) => {
      res.setHeader("content-type", "application/json")
      res.end(JSON.stringify({ keys: [idp.jwk] }))
    })
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      const port = typeof address === "object" && address ? address.port : 0
      resolve({ server, jwksUri: `http://127.0.0.1:${port}/certs` })
    })
  })

const sign = (
  idp: Idp,
  issuer: string,
  claims: Record<string, unknown> = {},
  options: jwt.SignOptions = {},
): string =>
  jwt.sign(
    { sub: "user-1", email: "u@example.com", ...claims },
    idp.privateKey,
    {
      algorithm: "RS256",
      keyid: idp.kid,
      issuer,
      expiresIn: "5m",
      ...options,
    },
  )

const signPayload = (idp: Idp, payload: string): string => {
  const header = { alg: "RS256", kid: idp.kid, typ: "JWT" }
  const input = [JSON.stringify(header), payload]
    .map((part) => Buffer.from(part).toString("base64url"))
    .join(".")
  const signature = crypto.sign("sha256", Buffer.from(input), idp.privateKey)
  return `${input}.${signature.toString("base64url")}`
}

type Outcome =
  | { result: "success"; user: unknown }
  | { result: "fail"; info: unknown }
  | { result: "error"; error: unknown }

// Drive the strategy exactly as @nestjs/passport's AuthGuard('jwt') does. `fail`
// maps to a 401, `error` to a 500 — the distinction lets us assert error→401.
const authenticate = (strategy: JwtStrategy, token: string): Promise<Outcome> =>
  new Promise((resolve) => {
    const req = { headers: { authorization: `Bearer ${token}` } }
    const driver = Object.create(strategy) as {
      success: (user: unknown) => void
      fail: (info: unknown) => void
      error: (error: unknown) => void
      redirect: () => void
      pass: () => void
      authenticate: (req: unknown) => void
    }
    driver.success = (user: unknown) => resolve({ result: "success", user })
    driver.fail = (info: unknown) => resolve({ result: "fail", info })
    driver.error = (error: unknown) => resolve({ result: "error", error })
    driver.redirect = () => resolve({ result: "fail", info: "redirect" })
    driver.pass = () => resolve({ result: "fail", info: "pass" })
    driver.authenticate(req)
  })

const ISS_A = "https://idp-a.example.com/realms/acme"
const ISS_B = "https://idp-b.example.com/realms/globex"
const ISS_UNKNOWN = "https://evil.example.com/realms/x"

describe("JwtStrategy", () => {
  let idpA: Idp
  let idpB: Idp
  let idpEvil: Idp // reuses A's kid but a different key
  let idpForgeB: Idp // reuses B's kid but a different key
  let jwksA: { server: http.Server; jwksUri: string }
  let jwksB: { server: http.Server; jwksUri: string }

  beforeAll(async () => {
    idpA = makeIdp("kid-A")
    idpB = makeIdp("kid-B")
    idpEvil = makeIdp("kid-A")
    idpForgeB = makeIdp("kid-B")
    jwksA = await startJwks(idpA)
    jwksB = await startJwks(idpB)
  })

  afterAll(() => {
    jwksA.server.close()
    jwksB.server.close()
  })

  describe("dynamic multi-issuer mode", () => {
    let strategy: JwtStrategy
    let resolveCalls: number

    beforeEach(() => {
      resolveCalls = 0
      const registry: Record<string, { jwksUri: string }> = {
        [ISS_A]: { jwksUri: jwksA.jwksUri },
        [ISS_B]: { jwksUri: jwksB.jwksUri },
      }
      const options: DynamicAuthOptions = {
        resolveIssuer: (iss) => {
          resolveCalls++
          return registry[iss] ?? null
        },
      }
      strategy = new JwtStrategy(options)
    })

    it("accepts a valid token from issuer A", async () => {
      const outcome = await authenticate(strategy, sign(idpA, ISS_A))
      expect(outcome.result).toBe("success")
    })

    it("accepts a valid token from issuer B on the same strategy instance", async () => {
      const outcome = await authenticate(strategy, sign(idpB, ISS_B))
      expect(outcome.result).toBe("success")
    })

    it("rejects an unknown issuer as an auth failure, not a server error", async () => {
      const outcome = await authenticate(strategy, sign(idpA, ISS_UNKNOWN))
      // fail => 401, never error => 500. This is the error→401 mapping guarantee.
      expect(outcome.result).toBe("fail")
    })

    it("rejects a token claiming a trusted iss but signed with the wrong key", async () => {
      const outcome = await authenticate(strategy, sign(idpEvil, ISS_B))
      expect(outcome.result).toBe("fail")
    })

    it("rejects a forged token reusing the real kid with a different private key", async () => {
      const outcome = await authenticate(strategy, sign(idpForgeB, ISS_B))
      expect(outcome.result).toBe("fail")
    })

    it("rejects a cross-issuer token (A's key claiming iss=B)", async () => {
      const outcome = await authenticate(strategy, sign(idpA, ISS_B))
      expect(outcome.result).toBe("fail")
    })

    it("rejects an expired token", async () => {
      const outcome = await authenticate(
        strategy,
        sign(idpA, ISS_A, {}, { expiresIn: -10 }),
      )
      expect(outcome.result).toBe("fail")
    })

    it("rejects a token with an unknown kid", async () => {
      const outcome = await authenticate(
        strategy,
        sign(idpA, ISS_A, {}, { keyid: "kid-NOPE" }),
      )
      expect(outcome.result).toBe("fail")
    })

    it("consults the resolver exactly once per request", async () => {
      await authenticate(strategy, sign(idpA, ISS_A))
      expect(resolveCalls).toBe(1)
    })

    it("rejects a resolver failure as an auth failure, not a server error", async () => {
      const options: DynamicAuthOptions = {
        resolveIssuer: () => Promise.reject(new Error("db down")),
      }
      const throwingStrategy = new JwtStrategy(options)
      const outcome = await authenticate(throwingStrategy, sign(idpA, ISS_A))
      expect(outcome.result).toBe("fail")
    })

    it("rejects an HS256 token forged with the RSA public key as the HMAC secret", async () => {
      const publicPem = idpA.publicKey
        .export({ type: "spki", format: "pem" })
        .toString()
      const forged = jwt.sign({ sub: "user-1" }, publicPem, {
        algorithm: "HS256",
        keyid: "kid-A",
        issuer: ISS_A,
        expiresIn: "5m",
      })
      const outcome = await authenticate(strategy, forged)
      expect(outcome.result).toBe("fail")
    })

    it("rejects an unsigned (alg: none) token", async () => {
      const header = Buffer.from(
        JSON.stringify({ alg: "none", kid: "kid-A", typ: "JWT" }),
      ).toString("base64url")
      const payload = Buffer.from(
        JSON.stringify({
          sub: "user-1",
          iss: ISS_A,
          exp: Math.floor(Date.now() / 1000) + 300,
        }),
      ).toString("base64url")
      const outcome = await authenticate(strategy, `${header}.${payload}.`)
      expect(outcome.result).toBe("fail")
    })
  })

  describe("audience validation", () => {
    let strategy: JwtStrategy

    beforeAll(() => {
      const options: DynamicAuthOptions = {
        resolveIssuer: (iss) =>
          iss === ISS_A ? { jwksUri: jwksA.jwksUri, audience: "myapp" } : null,
      }
      strategy = new JwtStrategy(options)
    })

    it("accepts a token with the expected audience", async () => {
      const outcome = await authenticate(
        strategy,
        sign(idpA, ISS_A, { aud: "myapp" }),
      )
      expect(outcome.result).toBe("success")
    })

    it("rejects a token minted for another audience", async () => {
      const outcome = await authenticate(
        strategy,
        sign(idpA, ISS_A, { aud: "other-client" }),
      )
      expect(outcome.result).toBe("fail")
    })

    it("rejects a token with no audience when one is required", async () => {
      const outcome = await authenticate(strategy, sign(idpA, ISS_A))
      expect(outcome.result).toBe("fail")
    })
  })

  describe("static single-issuer mode (back-compat)", () => {
    let strategy: JwtStrategy

    beforeEach(() => {
      const options: StaticAuthOptions = {
        jwksUri: jwksA.jwksUri,
        issuer: ISS_A,
      }
      strategy = new JwtStrategy(options)
    })

    it("accepts a valid token from the configured issuer", async () => {
      const outcome = await authenticate(strategy, sign(idpA, ISS_A))
      expect(outcome.result).toBe("success")
    })

    it("rejects a token from a different issuer", async () => {
      const outcome = await authenticate(strategy, sign(idpA, ISS_B))
      expect(outcome.result).toBe("fail")
    })

    it("rejects a token signed by a foreign key", async () => {
      const outcome = await authenticate(strategy, sign(idpB, ISS_A))
      expect(outcome.result).toBe("fail")
    })

    it("rejects an HS256 token forged with the RSA public key as the HMAC secret", async () => {
      const publicPem = idpA.publicKey
        .export({ type: "spki", format: "pem" })
        .toString()
      const forged = jwt.sign({ sub: "user-1" }, publicPem, {
        algorithm: "HS256",
        issuer: ISS_A,
        expiresIn: "5m",
      })
      const allowingHmac = new JwtStrategy({
        jwksUri: jwksA.jwksUri,
        issuer: ISS_A,
        algorithms: ["RS256", "HS256"],
      })
      const outcomes = [
        await authenticate(strategy, forged),
        await authenticate(allowingHmac, forged),
      ]
      expect(outcomes.map(({ result }) => result)).toEqual(["fail", "fail"])
    })

    it("accepts any issuer of a list, and rejects the others", async () => {
      const listed = new JwtStrategy({
        jwksUri: jwksA.jwksUri,
        issuer: [ISS_B, ISS_A] as unknown as string,
      })
      const outcomes = [
        await authenticate(listed, sign(idpA, ISS_A)),
        await authenticate(listed, sign(idpA, ISS_B)),
        await authenticate(listed, sign(idpA, ISS_UNKNOWN)),
      ]
      expect(outcomes.map(({ result }) => result)).toEqual([
        "success",
        "success",
        "fail",
      ])
    })

    it("refuses to start without a jwksUri", () => {
      expect(() => new JwtStrategy({ jwksUri: "", issuer: ISS_A })).toThrow(
        "jwksUri is required",
      )
    })
  })

  it("refuses a token without a signature", async () => {
    const { jwksUri } = jwksA
    const signed = sign(idpA, ISS_A, {}, { keyid: "unknown" })
    const token = signed.slice(0, signed.lastIndexOf(".") + 1)
    const outcomes = [
      await authenticate(new JwtStrategy({ jwksUri, issuer: ISS_A }), token),
      await authenticate(
        new JwtStrategy({ resolveIssuer: () => ({ jwksUri }) }),
        token,
      ),
    ]
    const refused = {
      result: "fail",
      info: new Error("signing key not found"),
    }
    expect(outcomes).toEqual([refused, refused])
  })

  describe("a signed payload that is not a JSON object", () => {
    it.each(["null", "[]", "1", '"text"', "text"])(
      "is rejected in every mode: %s",
      async (payload) => {
        const { jwksUri } = jwksA
        const token = signPayload(idpA, payload)
        const outcomes = [
          await authenticate(
            new JwtStrategy({ jwksUri, issuer: ISS_A }),
            token,
          ),
          await authenticate(new JwtStrategy({ jwksUri, issuer: "" }), token),
          await authenticate(
            new JwtStrategy({ resolveIssuer: () => ({ jwksUri }) }),
            token,
          ),
        ]
        expect(outcomes.map(({ result }) => result)).toEqual([
          "fail",
          "fail",
          "fail",
        ])
      },
    )
  })

  describe("claims", () => {
    let strategy: JwtStrategy

    beforeAll(() => {
      strategy = new JwtStrategy({ jwksUri: jwksA.jwksUri, issuer: ISS_A })
    })

    it("keeps every verified claim, custom ones included", async () => {
      const outcome = await authenticate(
        strategy,
        sign(idpA, ISS_A, {
          auth_time: 1793752873,
          birthdate: "1990-05-06",
          username_display: "Olive.R",
          preferred_username: "olive.r",
        }),
      )
      expect(outcome).toMatchObject({
        result: "success",
        user: {
          claims: {
            sub: "user-1",
            iss: ISS_A,
            email: "u@example.com",
            auth_time: 1793752873,
            birthdate: "1990-05-06",
            username_display: "Olive.R",
            preferred_username: "olive.r",
          },
        },
      })
    })

    it("leaves the existing fields unchanged", async () => {
      const outcome = await authenticate(
        strategy,
        sign(idpA, ISS_A, {
          preferred_username: "olive.r",
          realm_access: { roles: ["user"] },
          groups: ["/staff"],
          birthdate: "1990-05-06",
        }),
      )
      if (outcome.result !== "success") throw new Error(outcome.result)
      const { claims, ...fields } = outcome.user as Record<string, unknown>
      expect(claims).toBeDefined()
      expect(fields).toEqual({
        id: "user-1",
        email: "u@example.com",
        name: "olive.r",
        issuer: ISS_A,
        roles: ["user"],
        realmRoles: ["user"],
        clientRoles: {},
        groups: ["/staff"],
      })
    })
  })

  describe("roles", () => {
    const realmAndClientRoles = {
      realm_access: { roles: ["user", "admin"] },
      resource_access: {
        myapp: { roles: ["editor", "user"] },
        "other-client": { roles: ["superuser"] },
      },
    }

    const rolesOf = (outcome: Outcome) => {
      if (outcome.result !== "success") throw new Error(outcome.result)
      return (outcome.user as { roles: string[] }).roles
    }

    it("reads realm roles and the configured client's roles in static mode", async () => {
      const strategy = new JwtStrategy({
        jwksUri: jwksA.jwksUri,
        issuer: ISS_A,
        clientId: "myapp",
      })
      const outcome = await authenticate(
        strategy,
        sign(idpA, ISS_A, realmAndClientRoles),
      )
      expect(rolesOf(outcome)).toEqual(["user", "admin", "editor"])
    })

    it("reads only realm roles when no client is configured", async () => {
      const strategy = new JwtStrategy({
        jwksUri: jwksA.jwksUri,
        issuer: ISS_A,
      })
      const outcome = await authenticate(
        strategy,
        sign(idpA, ISS_A, realmAndClientRoles),
      )
      expect(rolesOf(outcome)).toEqual(["user", "admin"])
    })

    it("returns no roles when the token carries none", async () => {
      const strategy = new JwtStrategy({
        jwksUri: jwksA.jwksUri,
        issuer: ISS_A,
      })
      const outcome = await authenticate(strategy, sign(idpA, ISS_A))
      expect(rolesOf(outcome)).toEqual([])
    })

    it("ignores malformed role claims", async () => {
      const strategy = new JwtStrategy({
        jwksUri: jwksA.jwksUri,
        issuer: ISS_A,
        clientId: "myapp",
      })
      const outcome = await authenticate(
        strategy,
        sign(idpA, ISS_A, {
          realm_access: { roles: "admin" },
          resource_access: { myapp: { roles: [42, "editor"] } },
        }),
      )
      expect(rolesOf(outcome)).toEqual(["editor"])
    })

    it("exposes the verified issuer on the user", async () => {
      const strategy = new JwtStrategy({
        jwksUri: jwksA.jwksUri,
        issuer: ISS_A,
      })
      const outcome = await authenticate(strategy, sign(idpA, ISS_A))
      expect(outcome).toMatchObject({
        result: "success",
        user: { id: "user-1", issuer: ISS_A },
      })
    })

    it("ignores roles from a dynamic issuer that is not trusted for roles", async () => {
      const strategy = new JwtStrategy({
        resolveIssuer: (iss) =>
          iss === ISS_A ? { jwksUri: jwksA.jwksUri, clientId: "myapp" } : null,
      })
      const outcome = await authenticate(
        strategy,
        sign(idpA, ISS_A, realmAndClientRoles),
      )
      expect(rolesOf(outcome)).toEqual([])
    })

    it("reads roles per issuer in dynamic mode", async () => {
      const strategy = new JwtStrategy({
        resolveIssuer: (iss) => {
          if (iss === ISS_A) {
            return {
              jwksUri: jwksA.jwksUri,
              trustRoles: true,
              clientId: "myapp",
            }
          }
          if (iss === ISS_B) return { jwksUri: jwksB.jwksUri }
          return null
        },
      })

      const fromA = await authenticate(
        strategy,
        sign(idpA, ISS_A, realmAndClientRoles),
      )
      const fromB = await authenticate(
        strategy,
        sign(idpB, ISS_B, realmAndClientRoles),
      )

      expect(rolesOf(fromA)).toEqual(["user", "admin", "editor"])
      expect(rolesOf(fromB)).toEqual([])
    })

    it("exposes realm roles, every client's roles and groups even when roles are untrusted", async () => {
      const strategy = new JwtStrategy({
        resolveIssuer: (iss) =>
          iss === ISS_A ? { jwksUri: jwksA.jwksUri } : null,
      })
      const outcome = await authenticate(
        strategy,
        sign(idpA, ISS_A, {
          ...realmAndClientRoles,
          groups: ["/staff", "support"],
        }),
      )
      expect(outcome).toMatchObject({
        result: "success",
        user: {
          roles: [],
          realmRoles: ["user", "admin"],
          clientRoles: {
            myapp: ["editor", "user"],
            "other-client": ["superuser"],
          },
          groups: ["/staff", "support"],
        },
      })
    })

    it("drops malformed role and group claims from the structured fields", async () => {
      const strategy = new JwtStrategy({
        jwksUri: jwksA.jwksUri,
        issuer: ISS_A,
      })
      const outcome = await authenticate(
        strategy,
        sign(idpA, ISS_A, {
          realm_access: { roles: "admin" },
          resource_access: {
            myapp: { roles: [42, "editor"] },
            broken: null,
          },
          groups: "staff",
        }),
      )
      expect(outcome).toMatchObject({
        result: "success",
        user: {
          realmRoles: [],
          clientRoles: { myapp: ["editor"], broken: [] },
          groups: [],
        },
      })
    })

    it("keeps a __proto__ client as plain data", async () => {
      const strategy = new JwtStrategy({
        jwksUri: jwksA.jwksUri,
        issuer: ISS_A,
      })
      const token = sign(idpA, ISS_A, {
        resource_access: JSON.parse('{"__proto__": {"roles": ["admin"]}}'),
      })
      const outcome = await authenticate(strategy, token)
      if (outcome.result !== "success") throw new Error(outcome.result)
      const { clientRoles } = outcome.user as {
        clientRoles: Record<string, string[]>
      }
      expect(Object.getPrototypeOf(clientRoles)).toBe(Object.prototype)
      expect(Object.hasOwn(clientRoles, "__proto__")).toBe(true)
    })
  })
})
