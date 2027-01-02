# Bootstrap Module — `@lyrolab/nest-shared/bootstrap`

Application setup: `configureApp()` applies the common middleware, filters and Swagger UI.

## What Is This?

The `configureApp()` function takes a `NestExpressApplication` instance and applies:

- **Global ValidationPipe** — with `forbidNonWhitelisted: true` and `whitelist: true` to reject unknown request properties
- **Global Exception Filter** — `TypeOrmExceptionFilter` for consistent TypeORM error responses
- **CORS** — origins from `CORS_ORIGINS` (comma-separated), falling back to `FRONTEND_URL`, with `credentials: true`
- **Shutdown Hooks** — enables graceful shutdown; `shutdownHooks: false` leaves SIGTERM to the app (for a custom drain before `app.close()`)
- **Swagger UI** — served at `/api` (JSON at `/api-json`)

## How Do I Use It?

```typescript
// main.ts
import { NestFactory } from "@nestjs/core"
import { NestExpressApplication } from "@nestjs/platform-express"
import { configureApp } from "@lyrolab/nest-shared/bootstrap"
import { AppModule } from "./app.module"

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule)
  configureApp(app)
  await app.listen(process.env.PORT ?? 3000)
}
void bootstrap()
```

### Options

Every option is optional; `configureApp(app)` uses the defaults.

```typescript
configureApp(app, {
  // true (default) | false | CorsOptions merged over the defaults
  cors: { credentials: false },
  // true (default) | false | document options + `path`
  swagger: {
    path: "api",
    title: "My API",
    description: "My API",
    bearerAuth: true,
  },
  // merged over { whitelist: true, forbidNonWhitelisted: true }
  validationPipe: {
    transform: true,
    transformOptions: { enableImplicitConversion: false },
  },
})
```

| Option           | Type                             | Default | Description                                                                                                       |
| ---------------- | -------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------- |
| `cors`           | `boolean \| CorsOptions`         | `true`  | `false` skips CORS; an object is merged over the origin/credentials defaults                                      |
| `swagger`        | `boolean \| SwaggerSetupOptions` | `true`  | `false` skips Swagger UI; an object sets `path` and the [document options](../openapi/README.md#document-options) |
| `validationPipe` | `ValidationPipeOptions`          | —       | Merged over the whitelist defaults                                                                                |

### CORS Origins

`CORS_ORIGINS` accepts a comma-separated list; whitespace and empty entries are ignored. When it is unset or empty, `FRONTEND_URL` is used. `parseCorsOrigins(raw)` is exported for apps that need the same parsing elsewhere.

```bash
CORS_ORIGINS="https://app.example.com, https://admin.example.com"
```

## Generating the OpenAPI Document

`generateOpenApi()`, `createOpenApiDocument()` and `buildSwaggerConfig()` are exported here too. See [OpenAPI](../openapi/README.md) for their options and for the checks that make the generation fail.

## Environment Variables

| Variable       | Required | Default | Description                                                           |
| -------------- | :------: | ------- | --------------------------------------------------------------------- |
| `CORS_ORIGINS` |    ❌    | —       | Comma-separated allowed origins; takes precedence over `FRONTEND_URL` |
| `FRONTEND_URL` |    ❌    | —       | Allowed origin when `CORS_ORIGINS` is unset                           |
| `PORT`         |    ❌    | `3000`  | Application listen port                                               |

## Related Modules

- [OpenAPI](../openapi/README.md) — generates the document this module serves
- [Auth](../auth/README.md) — global `JwtAuthGuard` is applied separately via `SharedAuthModule`
- [Database](../database/README.md) — provides the `TypeOrmExceptionFilter` used by `configureApp`
- [Config](../config/README.md) — env validation for the variables above
