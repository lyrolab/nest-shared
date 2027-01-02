# Nest Shared

A collection of shared NestJS modules published to npm as `@lyrolab/nest-shared`. Provides reusable infrastructure components for NestJS applications across LyroLab projects.

## Installation

```bash
npm install @lyrolab/nest-shared
```

> **Note:** `@lyrolab/nest-shared` declares many peer dependencies. You'll need to install the ones you actually use. See each module's README for its specific peer dependency requirements.

## Module Catalog

| Module                                           | Import Path                           | Description                                                                                                              | Key Exports                                                                                   | Requires Config |
| ------------------------------------------------ | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- | :-------------: |
| [AI](./src/ai/README.md)                         | `@lyrolab/nest-shared/ai`             | OpenRouter AI service with response caching                                                                              | `SharedAiModule`, `AiService`, `aiAttribution()`                                              |       ✅        |
| [Auth](./src/auth/README.md)                     | `@lyrolab/nest-shared/auth`           | JWT/Keycloak authentication, roles and user provisioning                                                                 | `SharedAuthModule`, `JwtAuthGuard`, `RolesGuard`, `@Roles()`, `createUserProvisioningGuard()` |       ✅        |
| [Bootstrap](./src/bootstrap/README.md)           | `@lyrolab/nest-shared/bootstrap`      | App setup (CORS, ValidationPipe, Swagger)                                                                                | `configureApp()`, `parseCorsOrigins()`                                                        |       ✅        |
| [Bull](./src/bull/README.md)                     | `@lyrolab/nest-shared/bull`           | BullMQ queue integration backed by Redis                                                                                 | `SharedBullModule`                                                                            |       ✅        |
| [Cache](./src/cache/README.md)                   | `@lyrolab/nest-shared/cache`          | Redis-backed caching (preferred over raw Redis)                                                                          | `SharedCacheModule`                                                                           |       ✅        |
| [CASL](./src/casl/README.md)                     | `@lyrolab/nest-shared/casl`           | nest-casl subject hooks and permission test helper                                                                       | `BaseHook`, `getAbilityFactory()`                                                             |       ❌        |
| [Config](./src/config/README.md)                 | `@lyrolab/nest-shared/config`         | Fail-fast environment validation with class-validator                                                                    | `validateEnv()`, `registerConfig()`                                                           |       ❌        |
| [Database](./src/database/README.md)             | `@lyrolab/nest-shared/database`       | TypeORM + PostgreSQL with isolated test databases and CLI source                                                         | `SharedDatabaseModule`, `TypeOrmExceptionFilter`, `createCliDataSource()`                     |       ✅        |
| [ESLint](./src/eslint/README.md)                 | `@lyrolab/nest-shared/eslint`         | ESLint rules for architecture, DTOs, persisted models and AI calls                                                       | `nestArchitecturePlugin`                                                                      |       ❌        |
| [Health](./src/health/README.md)                 | `@lyrolab/nest-shared/health`         | Health check endpoint via Terminus                                                                                       | `SharedHealthModule`                                                                          |       ❌        |
| [Keycloak Admin](./src/keycloak-admin/README.md) | `@lyrolab/nest-shared/keycloak-admin` | Client-credentials Keycloak admin client for users: list, read, update, sign out, credentials, linked identities, delete | `KeycloakAdminModule`, `KeycloakAdminService`                                                 |       ✅        |
| [Observability](./src/observability/README.md)   | `@lyrolab/nest-shared/observability`  | OpenTelemetry traces, metrics and logs over OTLP                                                                         | `startTelemetry()`                                                                            |       ✅        |
| [OpenAPI](./src/openapi/README.md)               | `@lyrolab/nest-shared/openapi`        | Checked OpenAPI document generation, without a database                                                                  | `generateOpenApi()`, `createOpenApiDocument()`                                                |       ❌        |
| [Oxfmt](./src/oxfmt/README.md)                   | `@lyrolab/nest-shared/oxfmt`          | Shared Oxfmt config in the Lyrolab Prettier style                                                                        | `lyrolabOxfmt`                                                                                |       ❌        |
| [Oxlint](./src/oxlint/README.md)                 | `@lyrolab/nest-shared/oxlint`         | Shared type-aware Oxlint config with the NestJS rules                                                                    | `lyrolabNest()`, `lyrolabPlugin`                                                              |       ❌        |
| [Queue](./src/queue/README.md)                   | `@lyrolab/nest-shared/queue`          | Job processing with decorator-based processors and named queues                                                          | `SharedQueueModule`, `QueueService`, `@JobProcessor()`                                        |       ✅        |
| [Rate Limit](./src/rate-limit/README.md)         | `@lyrolab/nest-shared/rate-limit`     | Redis-backed route rate limiting on `@nestjs/throttler`                                                                  | `SharedRateLimitModule`, `@RateLimit()`, `RedisThrottlerStorage`                              |       ✅        |
| [Redis](./src/redis/README.md)                   | `@lyrolab/nest-shared/redis`          | Low-level Redis configuration                                                                                            | `SharedRedisModule`, `RedisConfig`                                                            |       ✅        |
| [Storage](./src/storage/README.md)               | `@lyrolab/nest-shared/storage`        | Object storage on S3 or S3-compatible servers, in memory for tests                                                       | `SharedStorageModule`, `StorageService`, `InMemoryStorageService`                             |       ✅        |
| [Testing](./src/testing/README.md)               | `@lyrolab/nest-shared/testing`        | Testing module with automatic mocks, and waiting for event listeners                                                     | `createTestingModule()`, `waitForEventListeners()`                                            |       ❌        |

## Quick Start

```typescript
// app.module.ts
import { Module } from "@nestjs/common"
import { ConfigModule } from "@nestjs/config"
import { SharedAuthModule } from "@lyrolab/nest-shared/auth"
import { SharedBootstrapModule } from "@lyrolab/nest-shared/bootstrap"
import { SharedCacheModule } from "@lyrolab/nest-shared/cache"
import { SharedDatabaseModule } from "@lyrolab/nest-shared/database"
import { SharedHealthModule } from "@lyrolab/nest-shared/health"
import { keycloakConfig } from "@lyrolab/nest-shared/auth"

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    SharedDatabaseModule.forRoot({
      entities: [__dirname + "/**/*.entity{.ts,.js}"],
    }),
    SharedAuthModule.forRoot(
      keycloakConfig(
        process.env.KEYCLOAK_URL ?? "http://localhost:8080",
        process.env.KEYCLOAK_REALM ?? "my-realm",
      ),
    ),
    SharedCacheModule.forRoot(),
    SharedHealthModule,
  ],
})
export class AppModule {}
```

```typescript
// main.ts
import { NestFactory } from "@nestjs/core"
import { configureApp } from "@lyrolab/nest-shared/bootstrap"
import { AppModule } from "./app.module"

async function bootstrap() {
  const app = await NestFactory.create(AppModule)
  configureApp(app) // Sets up CORS, ValidationPipe, Swagger, global filters
  await app.listen(process.env.PORT ?? 3000)
}
bootstrap()
```

### Using Modules in Services

```typescript
import { Injectable } from "@nestjs/common"
import { Inject } from "@nestjs/common"
import { CACHE_MANAGER } from "@nestjs/cache-manager"
import { Cache } from "cache-manager"
import { AiService, aiAttribution } from "@lyrolab/nest-shared/ai"
import { QueueService } from "@lyrolab/nest-shared/queue"
import { generateText } from "ai"

@Injectable()
export class MyService {
  constructor(
    private readonly aiService: AiService,
    private readonly queueService: QueueService,
    @Inject(CACHE_MANAGER) private cache: Cache,
  ) {}

  async process(input: string) {
    const cached = await this.cache.get(`input:${input}`)
    if (cached) return cached

    const result = await generateText({
      ...aiAttribution({ functionId: "input.process", actor: "system" }),
      model: this.aiService.model,
      system: "You are a helpful assistant.",
      prompt: input,
    })

    await this.cache.set(`input:${input}`, result.text)
    return result.text
  }
}
```

## Environment Variables

| Variable             | Required | Used By                   | Description                           |
| -------------------- | :------: | ------------------------- | ------------------------------------- |
| `DATABASE_URL`       |    ✅    | Database                  | PostgreSQL connection string          |
| `REDIS_URL`          |    ✅    | Redis, Cache, Bull, Queue | Redis connection string               |
| `CORS_ORIGINS`       |    ❌    | Bootstrap                 | Comma-separated CORS origins          |
| `FRONTEND_URL`       |    ❌    | Bootstrap                 | CORS origin when `CORS_ORIGINS` unset |
| `JWKS_URI`           |    ✅    | Auth                      | JWKS endpoint for JWT verification    |
| `JWT_ISSUER`         |    ✅    | Auth                      | JWT issuer to validate against        |
| `PORT`               |    ❌    | Bootstrap                 | App listen port (default: 3000)       |
| `CACHE_TTL`          |    ❌    | Cache                     | Cache TTL in seconds                  |
| `OPENROUTER_API_KEY` |    ✅    | AI                        | OpenRouter API key                    |
| `OTEL_ENABLED`       |    ❌    | Observability             | `false` disables telemetry            |
| `OTEL_EXPORTER_URL`  |    ❌    | Observability             | OTLP/gRPC collector endpoint          |
| `APP_STAGE`          |    ❌    | Observability             | Deployment environment name           |
| `NODE_ENV`           |    ❌    | All                       | Application environment               |

## Development

### Local Setup

```bash
# Clone and install
git clone https://github.com/lyrolab/nest-shared.git
cd nest-shared
npm ci

# Build
npm run build

# Run tests
npm test
npm run test:vitest # Vitest compatibility, on the built package
npm run test:cov   # With coverage

# Watch mode
npm run dev
```

The Keycloak admin and storage suites start their own Keycloak and S3-compatible containers with Testcontainers, so `npm test` needs a running Docker daemon.

Database acceptance tests need PostgreSQL. Follow the [local verification recipe](./src/database/README.md#library-verification) to start and stop your own server and run the complete suite. Without DATABASE_URL, Jest reports the database integration suite as skipped.

### Adding a New Module

1. Create `src/<module>/` with `index.ts` barrel export.
2. Write a `README.md` in the module directory.
3. Add the export entry in `package.json`:

```json
"./<module>": {
  "types": "./dist/<module>/index.d.ts",
  "import": "./dist/<module>/index.js",
  "require": "./dist/<module>/index.js"
}
```

4. Add a row to the **Module Catalog** table in this README.

### Code Quality

```bash
npm run lint          # Oxlint, with fixes
npm run lint:check    # Oxlint, as CI runs it
npm run format        # Oxfmt
npm run format:check  # Oxfmt, as CI runs it
npx lint-staged       # Pre-commit checks
npm test              # Jest
npm run test:vitest   # Vitest compatibility
```

Both tools use this package's own presets through its built `dist`, which `npm install` creates. After changing `src/oxlint` or `src/oxfmt`, run `npm run build` before linting.

## Publishing

This package uses **semantic-release** for automated publishing on the `main` branch.

- `feat:` commits → minor version bump
- `fix:` commits → patch version bump
- a `BREAKING CHANGE:` footer on either → major version bump (a `!` after the type is not recognized)

See [CLAUDE.md](./CLAUDE.md) for detailed contribution conventions.
