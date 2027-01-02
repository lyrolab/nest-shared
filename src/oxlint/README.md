# Oxlint Module — `@lyrolab/nest-shared/oxlint`

Shared [Oxlint](https://oxc.rs/docs/guide/usage/linter) config for NestJS projects.

## What Is This?

`lyrolabNest()` returns an Oxlint config with:

- Oxlint's `correctness` category for the `typescript`, `unicorn` and `oxc` plugins.
- The Oxlint equivalents of `@eslint/js` and `typescript-eslint` recommended.
- The type-aware rules of `typescript-eslint` recommended-type-checked (`no-floating-promises`, `no-unsafe-*`, …), run by `oxlint-tsgolint`. `no-floating-promises` and `no-unsafe-argument` warn, and the type-aware rules are off for JavaScript files, which sit outside the TypeScript program.
- `typescript/no-misused-spread`, which allows spreading a `string`. See [Copying class instances](#copying-class-instances).
- `typescript/no-explicit-any` off, and `typescript/unbound-method` off in specs (`expect(mock.method)`).
- The `lyrolab` JS plugin:

| Rule                                        | Default | Purpose                                                               |
| ------------------------------------------- | ------- | --------------------------------------------------------------------- |
| `lyrolab/dto-property-type-annotation`      | `error` | A `*.dto.ts` property with an initializer declares its type           |
| `lyrolab/each-requires-is-array`            | `error` | A class-validator decorator with `each: true` comes with `@IsArray()` |
| `lyrolab/no-persisted-property-initializer` | `error` | A persisted property has no initializer                               |
| `lyrolab/require-ai-attribution`            | off     | Every AI SDK call says what and who it is for                         |
| `lyrolab/restricted-syntax`                 | off     | ESLint's `no-restricted-syntax`, which Oxlint does not implement      |

The [ESLint module](../eslint/README.md#custom-rules) documents the first four with examples.

## How Do I Use It?

Install the linter: `npm i -D oxlint oxlint-tsgolint`.

```javascript
// oxlint.config.mjs (run with `oxlint -c oxlint.config.mjs`)
import { defineConfig } from "oxlint"
import { lyrolabNest } from "@lyrolab/nest-shared/oxlint"

export default defineConfig(
  lyrolabNest({
    ignores: ["src/generated/**"],
    rules: { "typescript/no-explicit-any": "warn" },
    overrides: [
      {
        files: ["src/**/*.ts"],
        excludeFiles: ["**/*.spec.ts"],
        rules: {
          "lyrolab/restricted-syntax": [
            "error",
            {
              selector: "Literal[value=/\\bAcme\\b/]",
              message: "Call productName().",
            },
          ],
        },
      },
    ],
  }),
)
```

Options:

| Option        | Default | Purpose                                                         |
| ------------- | ------- | --------------------------------------------------------------- |
| `typeChecked` | `true`  | Type-aware rules and `options.typeAware`.                       |
| `ignores`     | `[]`    | Extra ignore globs (`node_modules`, `dist`, `coverage` always). |
| `rules`       | `{}`    | Rules merged over the preset's.                                 |
| `overrides`   | `[]`    | Overrides appended after the preset's. Later overrides win.     |

## Copying Class Instances

`typescript/no-misused-spread` reports `{ ...user }` when `user` is a class instance: the copy loses the prototype, with its methods and accessors. For an entity or a DTO, write the copy that is meant:

```typescript
Object.assign(new User(), user, patch) // a User
repository.merge(user, patch) // the same entity, updated
Object.assign({}, dto) // a plain object
```

Only the type `string` can be allowed: both linters report a spread literal, constant or literal union, such as `[..."abc"]`, unless it is annotated as `string`.

To spread a data class anyway, allow it by name. The option replaces the preset's, so keep `"string"`:

```javascript
rules: {
  "typescript/no-misused-spread": ["error", { allow: ["string", "MoneyDto"] }],
}
```

## What It Exports

| Export             | Type     | Description                                                    |
| ------------------ | -------- | -------------------------------------------------------------- |
| `lyrolabNest`      | function | The config factory (also the default export)                   |
| `lyrolabPlugin`    | object   | The `lyrolab` JS plugin entry (`{ name, specifier }`)          |
| `recommendedRules` | object   | `@eslint/js` and `typescript-eslint` recommended, Oxlint names |
| `typeCheckedRules` | object   | `typescript-eslint` recommended-type-checked, Oxlint names     |
