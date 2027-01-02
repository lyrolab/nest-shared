# ESLint Module — `@lyrolab/nest-shared/eslint`

Custom NestJS architecture rules for the monorepo.

## What Is This?

Provides **`nestArchitecturePlugin`**, an ESLint plugin with custom rules for NestJS architecture, DTOs, persisted models and AI calls. The [Oxlint preset](../oxlint/README.md) has the DTO, model and AI rules under the `lyrolab/` prefix.

## Custom Rules

### `@lyrolab/nestjs-architecture/no-typeorm-in-non-repository`

Prevents importing TypeORM decorators and utilities (like `@Entity`, `@Column`, `getRepository`) outside of repository files.

```typescript
// ❌ Bad — TypeORM in a service
import { Entity } from "typeorm"

// ✅ Good — TypeORM only in repository files
```

### `@lyrolab/nestjs-architecture/no-repository-in-controller`

Prevents injecting repositories directly into controllers. Controllers should use services.

```typescript
// ❌ Bad — repository injected in controller
@Controller()
export class UserController {
  constructor(private repo: Repository<User>) {}
}

// ✅ Good — service injected in controller
@Controller()
export class UserController {
  constructor(private userService: UserService) {}
}
```

### `@lyrolab/nestjs-architecture/no-export-repository-in-module`

Prevents exporting repository providers from modules. Repositories should be encapsulated behind services.

### `@lyrolab/nestjs-architecture/dto-property-type-annotation`

In a `*.dto.ts` file, a property with an initializer must declare its type. TypeScript emits `Object` as the metadata of a property typed by its initializer, and validation and the OpenAPI document are built from that metadata.

```typescript
// ❌ Bad — documented as an object
limit = 20

// ✅ Good
limit: number = 20
```

### `@lyrolab/nestjs-architecture/each-requires-is-array`

A class-validator decorator with `each: true` needs `@IsArray()` on the same property. Without it, a value that is not an array is validated as if it were one item, and a single string passes. `@IsInstance(Set)` and `@IsInstance(Map)` are accepted too.

```typescript
// ❌ Bad — accepts "admin"
@IsString({ each: true })
roles: string[]

// ✅ Good
@IsArray()
@IsString({ each: true })
roles: string[]
```

### `@lyrolab/nestjs-architecture/no-persisted-property-initializer`

A property with a TypeORM column or relation decorator (`@VirtualColumn` excepted), Typegoose's `@prop` or `@nestjs/mongoose`'s `@Prop` must not have an initializer. `PartialType`, `PickType` and `OmitType` copy it into the DTO, so a partial update overwrites the stored value with the default.

```typescript
// ❌ Bad
@Column()
status: Status = Status.Draft

// ✅ Good — the default belongs to the database
@Column({ default: Status.Draft })
status: Status
```

A `new Model()` has no default until it is saved. Set the value where the record is created when the code reads it before.

### `@lyrolab/nestjs-architecture/require-ai-attribution`

Opt-in. Every `generateText`, `streamText`, `embed` and `embedMany` call of the AI SDK must say what it is for (`telemetry.functionId`) and who it is for (`runtimeContext.actor`), in the options written at the call. [`aiAttribution()`](../ai/README.md#attribution) sets both, and the rule accepts it when it is imported from `@lyrolab/nest-shared/ai`. `generateObject` and `streamObject` are refused, because the SDK gives them no `runtimeContext`: use `generateText` or `streamText` with `Output.object()`.

The rule recognizes functions imported from `ai`. It does not see calls through a wrapper, a dynamic `import()` or an agent class such as `ToolLoopAgent`.

```typescript
await generateText({
  ...aiAttribution({ functionId: "note.summarize", actor: `user:${userId}` }),
  model,
  prompt,
})
```

## How Do I Use It?

### In ESLint Flat Config

```javascript
// eslint.config.mjs
import { nestArchitecturePlugin } from "@lyrolab/nest-shared/eslint"

export default [
  {
    plugins: {
      "@lyrolab/nestjs-architecture": nestArchitecturePlugin,
    },
    rules: {
      ...nestArchitecturePlugin.configs.recommended.rules,
      // Or selectively:
      "@lyrolab/nestjs-architecture/no-typeorm-in-non-repository": "error",
    },
  },
]
```

### The recommended config applies every rule but `require-ai-attribution` as errors:

```javascript
"@lyrolab/nestjs-architecture/no-typeorm-in-non-repository": "error"
"@lyrolab/nestjs-architecture/no-repository-in-controller": "error"
"@lyrolab/nestjs-architecture/no-export-repository-in-module": "error"
"@lyrolab/nestjs-architecture/dto-property-type-annotation": "error"
"@lyrolab/nestjs-architecture/each-requires-is-array": "error"
"@lyrolab/nestjs-architecture/no-persisted-property-initializer": "error"
```

### With type information

`configs.recommendedTypeChecked` adds `@typescript-eslint/no-misused-spread` with the options of the [Oxlint preset](../oxlint/README.md#copying-class-instances). Register the `typescript-eslint` plugin and its `parserOptions.projectService` in the same config. `configs.recommended` needs no type information and does not report spreads.

## What It Exports

| Export                   | Type   | Description                                                                            |
| ------------------------ | ------ | -------------------------------------------------------------------------------------- |
| `nestArchitecturePlugin` | object | ESLint plugin with `rules`, `configs.recommended` and `configs.recommendedTypeChecked` |
