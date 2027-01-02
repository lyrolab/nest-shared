import { RuleTester } from "eslint"
import { nestArchitecturePlugin } from "."
import { dtoPropertyTypeAnnotation } from "./rules/dto-property-type-annotation"
import { eachRequiresIsArray } from "./rules/each-requires-is-array"
import { noPersistedPropertyInitializer } from "./rules/no-persisted-property-initializer"
import { requireAiAttribution } from "./rules/require-ai-attribution"

const ruleTester = new RuleTester({
  languageOptions: {
    parser: require("typescript-eslint").parser,
  },
})

type EslintRule = Parameters<RuleTester["run"]>[1]

ruleTester.run(
  "dto-property-type-annotation",
  dtoPropertyTypeAnnotation as unknown as EslintRule,
  {
    valid: [
      { filename: "a.dto.ts", code: `class A { page: number = 1 }` },
      { filename: "a.dto.ts", code: `class A { page?: number; name }` },
      { filename: "a.dto.ts", code: `class A { static readonly MAX = 1 }` },
      { filename: "a.service.ts", code: `class A { page = 1 }` },
    ],
    invalid: [
      {
        filename: "src/a.dto.ts",
        code: `class A { @IsInt() page = 1; readonly kind = "a" as const }`,
        errors: [{ messageId: "missingType" }, { messageId: "missingType" }],
      },
    ],
  },
)

ruleTester.run(
  "each-requires-is-array",
  eachRequiresIsArray as unknown as EslintRule,
  {
    valid: [
      `import { IsArray, IsString } from "class-validator"
       class A { @IsArray() @IsString({ each: true }) tags: string[] }`,
      `import * as v from "class-validator"
       class A { @v.IsString({ each: true }) @v.IsArray() tags: string[] }`,
      `import { IsString } from "class-validator"
       class A { @IsString({ each: false }) a: string; @IsString() b: string }`,
      `import { IsInstance, IsString } from "class-validator"
       class A {
         @IsInstance(Set) @IsString({ each: true }) tags: Set<string>
         @IsInstance(Map) @IsString({ each: true }) names: Map<string, string>
       }`,
      `import { Each } from "./rules/each"
       class A { @Each({ each: true }) tags: string[] }`,
    ],
    invalid: [
      {
        code: `import { IsIn as In, IsOptional } from "class-validator"
               class A { @IsOptional() @In(["a"], { each: true }) tags: string[] }`,
        errors: [{ messageId: "missingIsArray" }],
      },
      {
        code: `import { IsInstance, IsString } from "class-validator"
               class A { @IsInstance(Tags) @IsString({ each: true }) tags: Tags }`,
        errors: [{ messageId: "missingIsArray" }],
      },
      {
        code: `import * as v from "class-validator"
               import { IsArray } from "./is-array"
               class A { @IsArray() @v.ValidateNested({ "each": true }) items: B[] }`,
        errors: [{ messageId: "missingIsArray" }],
      },
    ],
  },
)

ruleTester.run(
  "no-persisted-property-initializer",
  noPersistedPropertyInitializer as unknown as EslintRule,
  {
    valid: [
      `import { Column } from "typeorm"
       class A { @Column({ default: 1 }) n: number; @Column() static s = 1; plain = 1 }`,
      `import { VirtualColumn } from "typeorm"
       class A { @VirtualColumn({ query: () => "SELECT 1" }) n: number = 0 }`,
      `import { Column } from "./table"
       class A { @Column() n = 1 }`,
      `import { Prop } from "@nestjs/mongoose"
       class A { @Prop({ default: 1 }) n: number }`,
    ],
    invalid: [
      {
        code: `import { Column, OneToMany, CreateDateColumn as Created } from "typeorm"
               class A {
                 @Column() n: number = 1
                 @OneToMany(() => B, (b) => b.a) bs: B[] = []
                 @Created() at = new Date()
               }`,
        errors: [
          { messageId: "initializer" },
          { messageId: "initializer" },
          { messageId: "initializer" },
        ],
      },
      {
        code: `import { prop } from "@typegoose/typegoose"
               class A { @prop() n: number = 1 }`,
        errors: [{ messageId: "initializer" }],
      },
      {
        code: `import { Prop } from "@nestjs/mongoose"
               class A { @Prop() n: number = 1 }`,
        errors: [{ messageId: "initializer" }],
      },
    ],
  },
)

ruleTester.run(
  "require-ai-attribution",
  requireAiAttribution as unknown as EslintRule,
  {
    valid: [
      `import { generateText } from "ai"
       import { aiAttribution } from "@lyrolab/nest-shared/ai"
       generateText({ model, prompt, ...aiAttribution({ functionId: "summary", actor }) })`,
      `import { generateText } from "ai"
       import { aiAttribution as attribute } from "@lyrolab/nest-shared/ai"
       generateText({ model, prompt, ...attribute({ functionId: "summary", actor }) })`,
      `import { embed } from "ai"
       embed({
         model,
         value,
         telemetry: { functionId: "search", includeRuntimeContext: { actor: true } },
         runtimeContext: { actor },
       })`,
      `import { generateText } from "./ai"
       generateText({ model })`,
      `import { generateText } from "ai"
       const run = (generateText) => generateText({ model })`,
      `import { embed } from "ai"
       import { aiAttribution as attribute } from "@lyrolab/nest-shared/ai"
       const run = (actor) => {
         { const attribute = 1 }
         return embed({ model, ...attribute({ functionId: "search", actor }) })
       }`,
      `import { tool } from "ai"
       tool({})`,
    ],
    invalid: [
      {
        code: `import { generateText as generate, embedMany } from "ai"
               generate({ model, prompt })
               embedMany(options)`,
        errors: [{ messageId: "missing" }, { messageId: "missing" }],
      },
      {
        code: `import * as ai from "ai"
               ai.streamText({ model, telemetry: { functionId: "chat" } })`,
        errors: [{ messageId: "missing" }],
      },
      {
        code: `import { embed } from "ai"
               embed({
                 model,
                 telemetry: { functionId: "search", includeRuntimeContext: { actor: false } },
                 runtimeContext: { actor },
               })`,
        errors: [{ messageId: "missing" }],
      },
      {
        code: `import { embed } from "ai"
               import { aiAttribution } from "./local"
               embed({ model, ...aiAttribution(who) })`,
        errors: [{ messageId: "missing" }],
      },
      {
        code: `import { embed } from "ai"
               import { aiAttribution as attribute } from "@lyrolab/nest-shared/ai"
               const run = (attribute) => embed({ model, ...attribute(who) })`,
        errors: [{ messageId: "missing" }],
      },
      {
        code: `import { embed } from "ai"
               import * as shared from "@lyrolab/nest-shared/ai"
               const run = (shared) => embed({ model, ...shared.aiAttribution(who) })`,
        errors: [{ messageId: "missing" }],
      },
      {
        code: `import { streamText } from "ai"
               import { aiAttribution } from "@lyrolab/nest-shared/ai"
               streamText({ ...aiAttribution(who), runtimeContext: { tenant } })`,
        errors: [{ messageId: "missing" }],
      },
      {
        code: `import { generateObject } from "ai"
               generateObject({ model, ...aiAttribution(who) })`,
        errors: [{ messageId: "objectCall" }],
      },
    ],
  },
)

describe("nestArchitecturePlugin", () => {
  it("recommends every rule except the AI attribution one", () => {
    const recommended = Object.keys(
      nestArchitecturePlugin.configs.recommended.rules ?? {},
    ).map((name) => name.replace("@lyrolab/nestjs-architecture/", ""))

    expect(recommended).toEqual(
      Object.keys(nestArchitecturePlugin.rules ?? {}).filter(
        (name) => name !== "require-ai-attribution",
      ),
    )
  })

  it("adds misused spreads to the type-checked config", () => {
    const { recommended, recommendedTypeChecked } =
      nestArchitecturePlugin.configs

    expect(recommendedTypeChecked.rules).toEqual({
      ...recommended.rules,
      "@typescript-eslint/no-misused-spread": ["error", { allow: ["string"] }],
    })
  })
})
