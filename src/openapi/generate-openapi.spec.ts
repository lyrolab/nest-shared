import {
  Body,
  CanActivate,
  Controller,
  Get,
  Module,
  ModuleMetadata,
  Post,
  Provider,
  Query,
  Scope,
  Type,
  UseGuards,
} from "@nestjs/common"
import { APP_GUARD } from "@nestjs/core"
import {
  ApiExcludeEndpoint,
  ApiProperty,
  ApiResponse,
  getSchemaPath,
  OpenAPIObject,
} from "@nestjs/swagger"
import { SchemaObjectMetadata } from "@nestjs/swagger/dist/interfaces/schema-object-metadata.interface"
import { Public } from "../auth/decorators/public.decorator"
import { SharedHealthModule } from "../health"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { generateOpenApi, GenerateOpenApiOptions } from "./generate-openapi"
import { ExplodingAppModule, GreetingController } from "./test-app.fixture"

describe("generateOpenApi", () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "openapi-"))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it("writes the document without instantiating providers", async () => {
    const outputPath = join(dir, "openapi.json")

    const document = await generateOpenApi(ExplodingAppModule, {
      title: "Test API",
      bearerAuth: true,
      outputPath,
    })

    const written = JSON.parse(
      readFileSync(outputPath, "utf8"),
    ) as OpenAPIObject
    expect(written).toEqual(JSON.parse(JSON.stringify(document)))
    expect(written.info.title).toBe("Test API")
    expect(written.security).toEqual([{ bearer: [] }])
    expect(Object.keys(written.paths)).toEqual(["/greetings"])
  })

  it("writes pretty-printed JSON to openapi.json in the working directory by default", async () => {
    const cwd = jest.spyOn(process, "cwd").mockReturnValue(dir)

    try {
      await generateOpenApi(ExplodingAppModule)
    } finally {
      cwd.mockRestore()
    }

    const content = readFileSync(join(dir, "openapi.json"), "utf8")
    expect(content).toContain('\n  "openapi"')
  })

  it("creates the output directory and applies `configure` and `transform`", async () => {
    const outputPath = join(dir, "nested/tmp/openapi.json")

    await generateOpenApi(ExplodingAppModule, {
      outputPath,
      configure: (app) => app.setGlobalPrefix("v1"),
      transform: (document) => {
        document.info.title = "Transformed"
      },
    })

    const written = JSON.parse(
      readFileSync(outputPath, "utf8"),
    ) as OpenAPIObject
    expect(Object.keys(written.paths)).toEqual(["/v1/greetings"])
    expect(written.info.title).toBe("Transformed")
  })

  it("rejects when the application cannot boot", async () => {
    @Module({ imports: [undefined as unknown as Type] })
    class BrokenModule {}

    await expect(generateOpenApi(BrokenModule)).rejects.toThrow(
      /cannot create|undefined/i,
    )
  })

  describe("checks", () => {
    const generate = (
      metadata: ModuleMetadata,
      options: GenerateOpenApiOptions = {},
    ) => {
      @Module(metadata)
      class AppModule {}
      return generateOpenApi(AppModule, {
        outputPath: join(dir, "openapi.json"),
        ...options,
      })
    }

    class Guard implements CanActivate {
      canActivate() {
        return true
      }
    }
    class ThrottlerGuard extends Guard {}
    class CustomThrottlerGuard extends ThrottlerGuard {}

    it("rejects `default` responses and writes nothing", async () => {
      @Public()
      @Controller("a")
      class DefaultResponseController {
        @Get()
        @ApiResponse({ description: "No status" })
        find() {}

        @Get("ok")
        @ApiResponse({ status: 200, description: "OK" })
        ok() {}
      }

      const error = await generate({
        controllers: [DefaultResponseController],
      }).catch((error: Error) => error)

      expect((error as Error).message).toBe(
        "Invalid OpenAPI document:\n- GET /a has a `default` response: give every @ApiResponse() a status",
      )
      expect(existsSync(join(dir, "openapi.json"))).toBe(false)
    })

    it("rejects object properties without a shape, wherever they are", async () => {
      class ChildDto {
        @ApiProperty()
        name!: string
      }
      class ShapelessDto {
        @ApiProperty()
        inferred!: Record<string, unknown>

        @ApiProperty({ type: [Object], nullable: true })
        list!: object[]

        @ApiProperty({
          type: "object",
          properties: {
            inner: { type: "object" } as SchemaObjectMetadata,
          },
        })
        nested!: object

        @ApiProperty({ type: "object", additionalProperties: true })
        freeForm!: Record<string, unknown>

        @ApiProperty({ type: ChildDto, description: "Described reference" })
        child!: ChildDto

        @ApiProperty({
          oneOf: [{ type: "string" }, { $ref: getSchemaPath(ChildDto) }],
        })
        union!: unknown

        @ApiProperty({
          anyOf: [
            { $ref: getSchemaPath(ChildDto) },
            { type: "object", nullable: true, enum: [null] },
          ],
        })
        childOrNull!: ChildDto | null
      }
      class FilterDto {
        @ApiProperty()
        filter!: object
      }
      @Public()
      @Controller("a")
      class ShapelessController {
        @Post()
        create(@Body() dto: ShapelessDto, @Query() filter: FilterDto) {
          return Boolean(dto && filter)
        }

        @Get()
        @ApiResponse({
          status: 200,
          description: "Inline",
          schema: { type: "object", properties: { meta: { type: "object" } } },
        })
        find() {}
      }

      const error = (await generate({
        controllers: [ShapelessController],
      }).catch((error: Error) => error)) as Error

      const paths = error.message
        .split("\n")
        .slice(1)
        .map((line) => line.slice(2, line.indexOf(" is an object")))
      expect(paths).toEqual([
        "ShapelessDto.inferred",
        "ShapelessDto.list[]",
        "ShapelessDto.nested.inner",
        "POST /a parameter filter",
        "GET /a 200 response.meta",
      ])
      expect(error.message).toContain("additionalProperties: true")
    })

    it("rejects routes without a guard, including undocumented ones", async () => {
      @Controller("a")
      class PartlyGuardedController {
        @Get()
        @UseGuards(Guard)
        guarded() {}

        @Get("public")
        @Public()
        open() {}

        @Get("limited")
        @UseGuards(CustomThrottlerGuard)
        limited() {}

        @Get("hidden")
        @ApiExcludeEndpoint()
        hidden() {}

        helper() {}
      }
      @Controller("b")
      @UseGuards(new Guard())
      class GuardedController {
        @Get()
        find() {}
      }

      const error = (await generate({
        controllers: [PartlyGuardedController, GuardedController],
      }).catch((error: Error) => error)) as Error

      expect(error.message.split("\n").slice(1)).toEqual([
        "- PartlyGuardedController.limited() has no guard: add one, or mark the route @Public()",
        "- PartlyGuardedController.hidden() has no guard: add one, or mark the route @Public()",
      ])
    })

    describe("with a global guard", () => {
      @Controller("a")
      class BareController {
        @Get()
        find() {}
      }
      const controllers = [BareController]

      it.each<[string, Provider[]]>([
        ["useClass", [{ provide: APP_GUARD, useClass: Guard }]],
        ["useExisting", [Guard, { provide: APP_GUARD, useExisting: Guard }]],
        [
          "useExisting of a string token",
          [
            { provide: "GUARD", useClass: Guard },
            { provide: APP_GUARD, useExisting: "GUARD" },
          ],
        ],
        ["useValue", [{ provide: APP_GUARD, useValue: new Guard() }]],
        [
          "a request-scoped class",
          [{ provide: APP_GUARD, useClass: Guard, scope: Scope.REQUEST }],
        ],
      ])("accepts every route (%s)", async (_, providers) => {
        await expect(
          generate({ controllers, providers }),
        ).resolves.toBeDefined()
      })

      it("accepts every route (useGlobalGuards)", async () => {
        await expect(
          generate(
            { controllers },
            { configure: (app) => app.useGlobalGuards(new Guard()) },
          ),
        ).resolves.toBeDefined()
      })

      it.each<[string, Provider[]]>([
        ["useClass", [{ provide: APP_GUARD, useClass: ThrottlerGuard }]],
        [
          "useExisting",
          [
            CustomThrottlerGuard,
            { provide: APP_GUARD, useExisting: CustomThrottlerGuard },
          ],
        ],
        ["useValue", [{ provide: APP_GUARD, useValue: new ThrottlerGuard() }]],
        [
          "useExisting of a string token",
          [
            { provide: "LIMITER", useClass: ThrottlerGuard },
            { provide: APP_GUARD, useExisting: "LIMITER" },
          ],
        ],
      ])("does not count a rate limiter (%s)", async (_, providers) => {
        await expect(generate({ controllers, providers })).rejects.toThrow(
          "BareController.find() has no guard",
        )
      })
    })

    describe("with a global guard built by a factory", () => {
      @Controller("a")
      class BareController {
        @Get()
        find() {}
      }
      const controllers = [BareController]
      const limiter = {
        provide: APP_GUARD,
        useFactory: () => new ThrottlerGuard(),
      }

      it.each<[string, Provider[]]>([
        ["useFactory", [limiter]],
        [
          "useExisting of a factory",
          [
            { ...limiter, provide: "LIMITER" },
            { provide: APP_GUARD, useExisting: "LIMITER" },
          ],
        ],
        [
          "a request-scoped factory",
          [{ ...limiter, scope: Scope.REQUEST, inject: [] }],
        ],
        [
          "a promised value",
          [
            {
              provide: APP_GUARD,
              useValue: Promise.resolve(new ThrottlerGuard()),
            },
          ],
        ],
      ])("asks to classify it (%s)", async (_, providers) => {
        await expect(generate({ controllers, providers })).rejects.toThrow(
          /APP_GUARD of AppModule .* `factoryGuardsControlAccess`[^]*BareController.find\(\) has no guard/,
        )
      })

      it("follows the classification", async () => {
        const metadata = { controllers, providers: [limiter] }

        await expect(
          generate(metadata, { factoryGuardsControlAccess: true }),
        ).resolves.toBeDefined()
        const error = (await generate(metadata, {
          factoryGuardsControlAccess: false,
        }).catch((error: Error) => error)) as Error
        expect(error.message).toBe(
          "Invalid OpenAPI document:\n- BareController.find() has no guard: add one, or mark the route @Public()",
        )
      })

      it("needs no classification when no route depends on it", async () => {
        await expect(
          generate({ controllers: [GreetingController], providers: [limiter] }),
        ).resolves.toBeDefined()
      })

      it("looks at the instance when the application is booted", async () => {
        const provide = APP_GUARD
        await expect(
          generate({ controllers, providers: [limiter] }, { preview: false }),
        ).rejects.toThrow(
          "Invalid OpenAPI document:\n- BareController.find() has no guard",
        )
        await expect(
          generate(
            {
              controllers,
              providers: [{ provide, useFactory: () => new Guard() }],
            },
            { preview: false },
          ),
        ).resolves.toBeDefined()
      })

      it("resolves an alias to a provider of a re-exported module", async () => {
        @Module({
          providers: [{ provide: "LIMITER", useClass: ThrottlerGuard }],
          exports: ["LIMITER"],
        })
        class LimiterModule {}
        @Module({ imports: [LimiterModule], exports: [LimiterModule] })
        class SharedModule {}

        await expect(
          generate({
            imports: [SharedModule],
            controllers,
            providers: [{ provide: APP_GUARD, useExisting: "LIMITER" }],
          }),
        ).rejects.toThrow(
          "Invalid OpenAPI document:\n- BareController.find() has no guard",
        )
      })
    })

    it("accepts the health module", async () => {
      await expect(
        generate({
          imports: [SharedHealthModule],
          controllers: [GreetingController],
        }),
      ).resolves.toMatchObject({
        paths: { "/health": expect.anything() as unknown },
      })
    })
  })

  it("loads without TypeORM", () => {
    jest.isolateModules(() => {
      jest.doMock("typeorm", () => {
        throw new Error("typeorm is not installed")
      })
      try {
        expect(() => jest.requireActual<object>("./index")).not.toThrow()
        expect(() => jest.requireActual<object>("../bootstrap")).toThrow(
          "typeorm is not installed",
        )
      } finally {
        jest.dontMock("typeorm")
      }
    })
  })
})
