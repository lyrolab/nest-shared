# OpenAPI Module — `@lyrolab/nest-shared/openapi`

`generateOpenApi()` writes the OpenAPI document of a NestJS application to disk for client generation, and fails when the document would mislead its clients or a route is left open by accident.

## Requirements

`@nestjs/swagger` and an HTTP adapter: the generation creates the application through Nest's default one, `@nestjs/platform-express`, which has to be installed even when the application runs on another. The application can use any persistence layer: this entry point loads neither TypeORM nor Mongoose. `@lyrolab/nest-shared/bootstrap` exports the same functions and does load TypeORM.

## How Do I Use It?

```typescript
// src/generate-openapi.ts
import { generateOpenApi } from "@lyrolab/nest-shared/openapi"
import { AppModule } from "./app.module"

generateOpenApi(AppModule, { title: "My API", bearerAuth: true })
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Failed to generate OpenAPI specification", error)
    process.exit(1)
  })
```

The module graph boots in Nest preview mode: controllers are scanned and providers are never instantiated, so no database, Redis or API key is needed. Env validation in `ConfigModule.forRoot` still runs, so set placeholder values for required variables before importing `AppModule` when generating in CI.

| Option                       | Type                              | Default              | Description                                                                                             |
| ---------------------------- | --------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------- |
| `outputPath`                 | `string`                          | `<cwd>/openapi.json` | Where the JSON file is written; missing directories are created                                         |
| `preview`                    | `boolean`                         | `true`               | `false` boots the full application instead                                                              |
| `configure`                  | `(app: INestApplication) => void` | —                    | What `main.ts` sets on the application and the document depends on: global prefix, versioning or guards |
| `factoryGuardsControlAccess` | `boolean`                         | —                    | Classifies [global guards built by a factory](#a-route-without-a-guard)                                 |
| …                            |                                   |                      | Plus every [document option](#document-options)                                                         |

Share `configure` with `main.ts` so both see the same routes:

```typescript
export const configureRoutes = (app: INestApplication) => {
  app.setGlobalPrefix("v1", { exclude: ["health"] })
}
```

## What Makes It Fail

Every problem is listed in one error, and no file is written.

### A `default` response

`@ApiResponse()` without a `status` documents a `default` response, which client generators treat as an error or a catch-all type. Set the status, or use the decorator that has one, such as `@ApiOkResponse()`.

### A bare `type: object` property

A property typed as an interface, `object`, `Record` or a union is documented as `type: object` with nothing else, so clients get an empty type. Give the property its DTO:

```typescript
@ApiProperty({ type: AddressDto })
address: AddressDto
```

An object that really is free-form says so with `additionalProperties`:

```typescript
@ApiProperty({ type: "object", additionalProperties: true })
metadata: Record<string, unknown>
```

Use a schema such as `additionalProperties: { type: "string" }` when the values share a type. The check covers component schemas, parameters, request bodies and responses, at any depth.

### A route without a guard

Each route needs a guard on its handler, its controller or the whole application (`APP_GUARD` or `app.useGlobalGuards()` in `configure`), or an explicit `@Public()` from `@lyrolab/nest-shared/auth`. Routes hidden from the document by `@ApiExcludeEndpoint()` are checked too.

`RateLimitGuard`, `ThrottlerGuard` and their subclasses do not count, because they authenticate nobody. Preview mode does not run factories, so it cannot tell what an `APP_GUARD` with `useFactory` returns. When a route has no other protection, the generation fails until the guard is provided with `useClass` or classified: `factoryGuardsControlAccess: true` when it controls access, `false` when it does not, like a rate limiter.

The check proves that a guard is present, not that it protects the route.

## Document Options

Shared by `generateOpenApi`, `createOpenApiDocument`, `buildSwaggerConfig` and the `swagger` option of [`configureApp`](../bootstrap/README.md), so the served and generated documents match when given the same options.

| Option            | Type                                            | Default | Description                                                              |
| ----------------- | ----------------------------------------------- | ------- | ------------------------------------------------------------------------ |
| `title`           | `string`                                        | —       | Document title                                                           |
| `description`     | `string`                                        | —       | Document description                                                     |
| `version`         | `string`                                        | `"1.0"` | Document version                                                         |
| `bearerAuth`      | `boolean`                                       | `false` | Adds the `bearer` scheme and requires it on every operation              |
| `customize`       | `(builder: DocumentBuilder) => DocumentBuilder` | —       | Extra builder calls: servers, OAuth2, API keys, security requirements    |
| `documentOptions` | `SwaggerDocumentOptions`                        | —       | Passed to `SwaggerModule.createDocument`: `include`, `extraModels`, …    |
| `transform`       | `(document: OpenAPIObject) => void`             | —       | Edits the finished document in place, for what the builder can't express |

`buildSwaggerConfig(options)` returns the `DocumentBuilder` config and `createOpenApiDocument(app, options)` returns the full document, for an application that serves it itself:

```typescript
const document = createOpenApiDocument(app, documentOptions)
SwaggerModule.setup("api", app, document)
```

These two functions run no check.

## Related Modules

- [Bootstrap](../bootstrap/README.md) — serves the document with Swagger UI
- [Auth](../auth/README.md) — `@Public()` and the global `JwtAuthGuard`
