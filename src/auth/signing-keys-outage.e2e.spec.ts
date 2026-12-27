import {
  Controller,
  Get,
  INestApplication,
  Injectable,
  Logger,
  Module,
  UseGuards,
} from "@nestjs/common"
import { AuthGuard, PassportStrategy } from "@nestjs/passport"
import { Test } from "@nestjs/testing"
import * as crypto from "crypto"
import * as http from "http"
import * as jwt from "jsonwebtoken"
import { Strategy } from "passport-strategy"
import { agent as request } from "supertest"
import { JwtAuthGuard } from "./guards/jwt-auth.guard"
import { AuthModuleOptions } from "./interfaces/auth-module-options.interface"
import { SharedAuthModule } from "./shared-auth.module"

const ISSUER = "https://idp.example.com/realms/acme"
const OTHER_ISSUER = "https://idp.example.com/realms/globex"
const AUDIENCE = "app"

class TestIdp {
  readonly keyPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 })
  status = 200
  private readonly server = http.createServer((_req, res) => {
    res.writeHead(this.status, { "content-type": "application/json" })
    res.end(
      JSON.stringify({
        keys: [
          {
            ...this.keyPair.publicKey.export({ format: "jwk" }),
            kid: "key-1",
            use: "sig",
            alg: "RS256",
          },
        ],
      }),
    )
  })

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

  token(options: jwt.SignOptions = {}, privateKey = this.keyPair.privateKey) {
    return jwt.sign({ sub: "user-1" }, privateKey, {
      algorithm: "RS256",
      keyid: "key-1",
      issuer: ISSUER,
      audience: AUDIENCE,
      expiresIn: "5m",
      ...options,
    })
  }

  stop() {
    this.server.closeAllConnections()
    return new Promise((resolve) => this.server.close(resolve))
  }
}

@Injectable()
class NextStrategy extends PassportStrategy(Strategy, "next") {
  authenticate() {
    this.success({ id: "next" })
  }

  validate() {}
}

@Controller()
class TestController {
  @UseGuards(JwtAuthGuard)
  @Get("me")
  me() {
    return { ok: true }
  }

  @UseGuards(AuthGuard("jwt"))
  @Get("passport")
  passport() {
    return { ok: true }
  }

  @UseGuards(AuthGuard(["jwt", "next"]))
  @Get("chain")
  chain() {
    return { ok: true }
  }
}

describe.each<[string, (idp: TestIdp, other: TestIdp) => AuthModuleOptions]>([
  [
    "a single issuer",
    ({ jwksUri }) => ({ jwksUri, issuer: ISSUER, audience: AUDIENCE }),
  ],
  [
    "issuers resolved per token",
    (idp, other) => ({
      resolveIssuer: (iss) => {
        if (iss === ISSUER) return { jwksUri: idp.jwksUri, audience: AUDIENCE }
        if (iss === OTHER_ISSUER) return { jwksUri: other.jwksUri }
        return null
      },
    }),
  ],
])("signing keys that can't be read, with %s (e2e)", (_mode, options) => {
  let app: INestApplication
  let idp: TestIdp
  let other: TestIdp

  beforeEach(async () => {
    jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined)
    idp = await new TestIdp().start()
    other = await new TestIdp().start()

    @Module({
      imports: [SharedAuthModule.forRoot(options(idp, other))],
      controllers: [TestController],
      providers: [NextStrategy],
    })
    class AppModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile()
    app = moduleRef.createNestApplication()
    await app.init()
  })

  afterEach(async () => {
    jest.restoreAllMocks()
    await app.close()
    await idp.stop()
    await other.stop()
  })

  const get = (token: string, path = "/me") =>
    request(app.getHttpServer() as http.Server)
      .get(path)
      .set("Authorization", `Bearer ${token}`)

  it.each(["/me", "/passport"])(
    "answers 503 with a stable code on %s for a token it can't check",
    async (path) => {
      idp.status = 500

      const response = await get(idp.token(), path)
      expect(response.status).toBe(503)
      expect(response.body).toMatchObject({
        statusCode: 503,
        code: "auth.signing_keys_unavailable",
      })
    },
  )

  it("keeps accepting a good token, and refusing bad ones, with a known key", async () => {
    await get(idp.token()).expect(200)
    idp.status = 500
    const stranger = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 })

    await get(idp.token()).expect(200)
    await get(idp.token({}, stranger.privateKey)).expect(401)
    await get(idp.token({ expiresIn: -10 })).expect(401)
    await get(idp.token({ audience: "other-app" })).expect(401)
    await get(idp.token({ issuer: "https://evil.example.com" })).expect(401)
  })

  it("refuses what no key can make good without reading the keys", async () => {
    idp.status = 500
    const unsigned = jwt.sign({ sub: "user-1" }, "", {
      algorithm: "none",
      keyid: "key-1",
      issuer: ISSUER,
      audience: AUDIENCE,
      expiresIn: "5m",
    })

    await get(unsigned).expect(401)
    await get("not-a-token").expect(401)
    await request(app.getHttpServer() as http.Server)
      .get("/me")
      .expect(401)
  })

  it("refuses a token without a signature", async () => {
    const withoutSignature = (token: string) =>
      token.slice(0, token.lastIndexOf(".") + 1)

    await get(withoutSignature(idp.token({ keyid: "unknown" }))).expect(401)
    await get(withoutSignature(idp.token())).expect(401)
    await get(idp.token()).expect(200)
  })

  it("hands a token it would never accept to the next strategy", async () => {
    idp.status = 500
    const foreign = idp.token({ issuer: "https://partner.example.com" })
    const hmac = jwt.sign({ sub: "user-1" }, "secret", { issuer: ISSUER })

    await get(foreign, "/chain").expect(200)
    await get(hmac, "/chain").expect(200)
    await get(idp.token(), "/chain").expect(503)
  })

  it("accepts a good token after tokens that name made-up keys", async () => {
    for (let index = 0; index < 20; index++) {
      const { status } = await get(idp.token({ keyid: `made-up-${index}` }))
      expect([401, 503]).toContain(status)
    }

    await get(idp.token()).expect(200)
  })
})
