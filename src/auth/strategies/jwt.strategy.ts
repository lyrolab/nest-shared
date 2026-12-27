import { Inject, Injectable, ServiceUnavailableException } from "@nestjs/common"
import { PassportStrategy } from "@nestjs/passport"
import { Request } from "express"
import {
  Algorithm,
  decode,
  JwtHeader,
  JwtPayload as SignedJwtPayload,
} from "jsonwebtoken"
import { ExtractJwt, SecretOrKeyProvider, Strategy } from "passport-jwt"
import { AUTH_MODULE_OPTIONS } from "../auth.constants"
import { JwksSigningKeys } from "../helpers/jwks-signing-keys"
import {
  AuthModuleOptions,
  DynamicAuthOptions,
  isDynamicAuthOptions,
  ResolvedIssuer,
  StaticAuthOptions,
} from "../interfaces/auth-module-options.interface"
import { AuthUser, JwtPayload } from "../models/jwt-payload"

// Pinning the algorithm allowlist closes the alg-confusion hole (`alg: none`, or an
// RS public key abused as an HS256 secret). Applied to both the static and dynamic
// paths.
const DEFAULT_ALGORITHMS: Algorithm[] = ["RS256"]

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  private readonly roleSource: (request: Request) => RoleSource | null

  constructor(@Inject(AUTH_MODULE_OPTIONS) options: AuthModuleOptions) {
    const algorithms = (options.algorithms ?? DEFAULT_ALGORITHMS) as Algorithm[]

    if (isDynamicAuthOptions(options)) {
      // The issuer config resolved while picking the signing key is reused in
      // validate() so roles are read under the same trust decision, without a
      // second resolver call.
      const resolved = new WeakMap<Request, ResolvedIssuer>()
      super({
        jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
        ignoreExpiration: false,
        algorithms,
        passReqToCallback: true,
        secretOrKeyProvider: JwtStrategy.dynamicSecretOrKeyProvider(
          options,
          algorithms,
          resolved,
        ),
      })
      this.roleSource = (request) => {
        const config = resolved.get(request)
        return config?.trustRoles ? { clientId: config.clientId } : null
      }
    } else {
      super({
        jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
        ignoreExpiration: false,
        algorithms,
        passReqToCallback: true,
        issuer: options.issuer,
        audience: options.audience,
        secretOrKeyProvider: JwtStrategy.staticSecretOrKeyProvider(
          options,
          algorithms,
        ),
      })
      this.roleSource = () => ({ clientId: options.clientId })
    }
  }

  // passport-jwt reports every key lookup error as a refused token (401). A token
  // that can't be checked goes out as an error instead, which keeps its 503.
  // Passport calls this on a copy of the strategy made for the request.
  authenticate(request: Request, options?: object): void {
    const refuse = this.fail.bind(this) as (reason?: unknown) => void
    this.fail = (reason?: unknown) =>
      reason instanceof ServiceUnavailableException
        ? this.error(reason)
        : refuse(reason)
    super.authenticate(request, options)
  }

  validate(request: Request, payload: JwtPayload): AuthUser {
    const roleSource = this.roleSource(request)
    return {
      id: payload.sub,
      email: payload.email,
      name: payload.preferred_username,
      issuer: payload.iss,
      roles: roleSource ? extractRoles(payload, roleSource.clientId) : [],
      realmRoles: stringList(payload.realm_access?.roles),
      clientRoles: extractClientRoles(payload),
      groups: stringList(payload.groups),
      claims: { ...payload },
    }
  }

  /**
   * Refuses, before reading the keys, a token that no key makes good: it may belong
   * to the next strategy of an `AuthGuard(["jwt", ...])`, which a 503 would skip.
   */
  private static staticSecretOrKeyProvider(
    { jwksUri, issuer }: StaticAuthOptions,
    algorithms: Algorithm[],
  ): SecretOrKeyProvider {
    if (!jwksUri) throw new Error("SharedAuthModule: jwksUri is required")
    const keys = new JwksSigningKeys()

    return (_request: Request, rawJwt: string, done) => {
      const token = readUnverified(rawJwt)
      if (!token || !isAllowed(token.header, algorithms)) {
        return done(new Error("malformed token or algorithm not allowed"))
      }
      if (issuer && ![issuer].flat().includes(token.payload.iss as string)) {
        return done(new Error("issuer mismatch"))
      }
      keys
        .find(jwksUri, token.header.kid)
        .then((key) => provideKey(key, done))
        .catch(done)
    }
  }

  /**
   * Resolves the signing key for a token by routing on its `iss`. The token is
   * decoded unverified only to read routing claims (`iss`, `kid`) and to reject on a
   * mismatched audience — never to accept it. Acceptance is still gated by verifying
   * the signature against the resolved issuer's JWKS, so a forged `iss`/`aud` buys
   * nothing.
   *
   * Every failure path calls `done(error)`, which surfaces as an auth failure (401),
   * not an error (500), and the issuer-internal reason never reaches the client. The
   * one exception is a signing key that can't be read: it surfaces as a 503.
   */
  private static dynamicSecretOrKeyProvider(
    options: DynamicAuthOptions,
    algorithms: Algorithm[],
    resolved: WeakMap<Request, ResolvedIssuer>,
  ): SecretOrKeyProvider {
    const keys = new JwksSigningKeys()

    return (request: Request, rawJwt: string, done) => {
      const token = readUnverified(rawJwt)
      if (!token || !isAllowed(token.header, algorithms)) {
        return done(new Error("malformed token or algorithm not allowed"))
      }

      const iss = token.payload.iss
      const kid = token.header.kid
      if (typeof iss !== "string" || iss.length === 0) {
        return done(new Error("missing iss"))
      }

      Promise.resolve(options.resolveIssuer(iss))
        .then((config) => {
          if (!config) {
            return done(new Error("untrusted issuer"))
          }
          if (!audienceMatches(config.audience, token.payload)) {
            return done(new Error("audience mismatch"))
          }
          resolved.set(request, config)

          return keys
            .find(config.jwksUri, kid)
            .then((key) => provideKey(key, done), done)
        })
        // Fail closed: a resolver throw rejects the token instead of wedging the
        // request.
        .catch(() => done(new Error("issuer resolution failed")))
    }
  }
}

/** Null unless the payload is a JSON object. */
function readUnverified(
  rawJwt: string,
): { header: JwtHeader; payload: SignedJwtPayload } | null {
  try {
    const decoded = decode(rawJwt, { complete: true })
    const payload: unknown = decoded?.payload
    if (!decoded || !isClaims(payload)) return null
    return { header: decoded.header, payload }
  } catch {
    return null
  }
}

function isClaims(payload: unknown): payload is SignedJwtPayload {
  return (
    typeof payload === "object" && payload !== null && !Array.isArray(payload)
  )
}

function isAllowed({ alg }: JwtHeader, algorithms: Algorithm[]): boolean {
  return algorithms.includes(alg as Algorithm)
}

function provideKey(
  key: string | null,
  done: Parameters<SecretOrKeyProvider>[2],
): void {
  if (key === null) return done(new Error("signing key not found"))
  done(null, key)
}

interface RoleSource {
  clientId?: string
}

function extractRoles(payload: JwtPayload, clientId?: string): string[] {
  const clientAccess =
    clientId &&
    payload.resource_access &&
    Object.hasOwn(payload.resource_access, clientId)
      ? payload.resource_access[clientId]
      : undefined
  return [
    ...new Set([
      ...stringList(payload.realm_access?.roles),
      ...stringList(clientAccess?.roles),
    ]),
  ]
}

// Object.fromEntries defines own properties, so a client named "__proto__"
// cannot reach the prototype.
function extractClientRoles(payload: JwtPayload): Record<string, string[]> {
  const access: unknown = payload.resource_access
  if (typeof access !== "object" || access === null) return {}
  return Object.fromEntries(
    Object.entries(access).map(([clientId, entry]) => [
      clientId,
      stringList((entry as { roles?: unknown } | null)?.roles),
    ]),
  )
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : []
}

function audienceMatches(
  expected: string | string[] | undefined,
  payload: SignedJwtPayload,
): boolean {
  if (expected === undefined) {
    return true
  }
  const expectedList = Array.isArray(expected) ? expected : [expected]
  const claim = payload.aud
  const claimList =
    claim === undefined ? [] : Array.isArray(claim) ? claim : [claim]
  return expectedList.some((value) => claimList.includes(value))
}
