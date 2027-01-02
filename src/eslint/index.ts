import type { TSESLint } from "@typescript-eslint/utils"
import { noTypeormInNonRepository } from "./rules/no-typeorm-in-non-repository"
import { noRepositoryInController } from "./rules/no-repository-in-controller"
import { noExportRepositoryInModule } from "./rules/no-export-repository-in-module"
import { dtoPropertyTypeAnnotation } from "./rules/dto-property-type-annotation"
import { eachRequiresIsArray } from "./rules/each-requires-is-array"
import { noPersistedPropertyInitializer } from "./rules/no-persisted-property-initializer"
import { requireAiAttribution } from "./rules/require-ai-attribution"

const plugin: TSESLint.FlatConfig.Plugin = {
  meta: {
    name: "@lyrolab/nestjs-architecture",
  },
  rules: {
    "no-typeorm-in-non-repository": noTypeormInNonRepository,
    "no-repository-in-controller": noRepositoryInController,
    "no-export-repository-in-module": noExportRepositoryInModule,
    "dto-property-type-annotation": dtoPropertyTypeAnnotation,
    "each-requires-is-array": eachRequiresIsArray,
    "no-persisted-property-initializer": noPersistedPropertyInitializer,
    "require-ai-attribution": requireAiAttribution,
  },
}

const recommended: TSESLint.FlatConfig.Config = {
  plugins: {
    "@lyrolab/nestjs-architecture": plugin,
  },
  rules: {
    "@lyrolab/nestjs-architecture/no-typeorm-in-non-repository": "error",
    "@lyrolab/nestjs-architecture/no-repository-in-controller": "error",
    "@lyrolab/nestjs-architecture/no-export-repository-in-module": "error",
    "@lyrolab/nestjs-architecture/dto-property-type-annotation": "error",
    "@lyrolab/nestjs-architecture/each-requires-is-array": "error",
    "@lyrolab/nestjs-architecture/no-persisted-property-initializer": "error",
  },
}

// Registers no plugin: the application registers typescript-eslint itself, with its type information.
const recommendedTypeChecked: TSESLint.FlatConfig.Config = {
  ...recommended,
  rules: {
    ...recommended.rules,
    "@typescript-eslint/no-misused-spread": ["error", { allow: ["string"] }],
  },
}

export const nestArchitecturePlugin = {
  ...plugin,
  configs: { recommended, recommendedTypeChecked },
}
