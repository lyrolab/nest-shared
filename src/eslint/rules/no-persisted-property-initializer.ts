import type { TSESLint } from "@typescript-eslint/utils"
import { FileImports, ImportedSymbol } from "../helpers/ast"

const PERSISTED_DECORATORS: Record<string, RegExp> = {
  typeorm: /^(?!Virtual).*Column$|^(One|Many)To(One|Many)$/,
  "@typegoose/typegoose": /^prop$/,
  "@nestjs/mongoose": /^Prop$/,
}

const isPersisted = (symbol: ImportedSymbol | undefined) =>
  symbol !== undefined &&
  Object.hasOwn(PERSISTED_DECORATORS, symbol.source) &&
  PERSISTED_DECORATORS[symbol.source].test(symbol.name)

export const noPersistedPropertyInitializer: TSESLint.RuleModule<"initializer"> =
  {
    meta: {
      type: "problem",
      docs: {
        description:
          "A persisted property must not have an initializer, which mapped DTO types copy.",
      },
      messages: {
        initializer:
          "Move this default to the decorator's `default` option or to the code that creates the record: PartialType, PickType and OmitType copy the initializer, so a partial update overwrites the stored value.",
      },
      schema: [],
    },
    defaultOptions: [],
    create(context) {
      const imports = new FileImports(context.sourceCode.ast)
      return {
        PropertyDefinition(node) {
          if (node.static || !node.value) return
          const persisted = node.decorators.some((decorator) =>
            isPersisted(imports.resolveDecorator(decorator)),
          )
          if (persisted) {
            context.report({ node: node.value, messageId: "initializer" })
          }
        },
      }
    },
  }
