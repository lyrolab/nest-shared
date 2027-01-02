# Nest Shared — `@lyrolab/nest-shared`

A collection of shared NestJS modules published to npm as `@lyrolab/nest-shared`. Provides reusable infrastructure components (AI, Auth, Bootstrap, Bull/Queue, Cache, Database, ESLint, Health, OpenAPI, Oxfmt, Oxlint, Rate Limit, Redis, Storage, Testing) used across LyroLab projects.

## Repository Structure

```
nest-shared/
├── src/
│   ├── ai/           # OpenRouter AI service with caching
│   ├── auth/         # JWT/Keycloak authentication
│   ├── bootstrap/    # App setup (CORS, ValidationPipe, Swagger)
│   ├── bull/         # BullMQ queue integration
│   ├── cache/        # Redis-backed caching
│   ├── database/     # TypeORM + PostgreSQL connections
│   ├── eslint/       # Shared ESLint config + custom rules
│   ├── health/       # Health check endpoint (Terminus)
│   ├── openapi/      # Checked OpenAPI document generation
│   ├── oxfmt/        # Shared Oxfmt config
│   ├── oxlint/       # Shared Oxlint config + JS plugin
│   ├── queue/        # Job processing with decorators
│   ├── rate-limit/   # Redis-backed route rate limiting
│   ├── redis/        # Low-level Redis config
│   ├── storage/      # Object storage on S3, in memory for tests
│   └── testing/      # Testing module with automatic mocks, event listener waiting
├── package.json      # Exports map — each module has its own entry
├── oxlint.config.mts # Oxlint config of this repo (own preset, from dist)
├── oxfmt.config.mts  # Oxfmt config of this repo (own preset, from dist)
└── README.md         # Module catalog table
```

## Conventions

### Module Structure

- Each module lives in `src/<module>/` with its own `index.ts` barrel export.
- Every module **must** have a `README.md` in its directory explaining what it does, how to use it, and what configuration it requires.

### Adding a New Module

1. Create `src/<module>/` with an `index.ts` that re-exports all public symbols.
2. Write a `README.md` for the module.
3. Add an entry to the `exports` map in `package.json`:

```json
"./<module>": {
  "types": "./dist/<module>/index.d.ts",
  "import": "./dist/<module>/index.js",
  "require": "./dist/<module>/index.js"
}
```

4. Update the root `README.md` module catalog table to include the new module.

### Code Style

- TypeScript, NestJS conventions.
- Use `@nestjs/common` decorators and patterns.
- Dynamic modules use `forRoot()` / `forRootAsync()` / `forTest()` naming.
- Tests use Jest and live alongside source files (`*.spec.ts`). `*.vitest.ts` files run with Vitest and cover what consumers use from Vitest or ESM-only packages.

### Comments

Write self-documenting code; don't comment. Only comment to explain a non-obvious _why_ (a workaround, a gotcha, a subtle invariant) — never to restate _what_ the code does.

### Writing (code, docs, PRs, messages)

Describe only the current state. Never narrate history or the path that led here ("previously we used X but…", "changed from…", "now we…"). When editing a doc that describes an old state, overwrite it as if the new state always was — no diff-speak, no "updated to".

## Releases

This package uses **semantic-release** for automated publishing. Releases are triggered by pushing to the `main` branch.

### Commit Convention

Use [Conventional Commits](https://www.conventionalcommits.org/):

- `feat: ...` — minor release (new feature)
- `fix: ...` — patch release (bug fix)
- a `BREAKING CHANGE: ...` footer on either — major release, through the `breaking` rule of `.releaserc.json`. A `!` after the type is not recognized and releases nothing.
- `chore:`, `docs:`, `refactor:`, `test:`, `style:` — no release

### Release Workflow

```bash
git commit -m "feat: add new module for X"
git push origin main
# semantic-release CI pipeline will:
#   1. Determine next version from commits
#   2. Generate changelog
#   3. Publish to npm
#   4. Create GitHub release
```

## Local Development

```bash
# Install dependencies
npm install

# Build
npm run build

# Test
npm test
npm run test:vitest

# Lint and format (add :check for the read-only CI variants)
npm run lint
npm run format

# Watch mode
npm run dev
```
