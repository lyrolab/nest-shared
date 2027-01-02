import type { TSESLint } from "@typescript-eslint/utils"

export const dtoPropertyTypeAnnotation: TSESLint.RuleModule<"missingType"> = {
  meta: {
    type: "problem",
    docs: {
      description:
        "A DTO property with an initializer must declare its type, which decorator metadata and the OpenAPI document are built from.",
    },
    messages: {
      missingType:
        "Annotate the type of this DTO property: TypeScript emits `Object` as the metadata of a property typed by its initializer.",
    },
    schema: [],
  },
  defaultOptions: [],
  create(context) {
    if (!context.filename.endsWith(".dto.ts")) return {}
    return {
      PropertyDefinition(node) {
        if (node.static || !node.value || node.typeAnnotation) return
        context.report({ node, messageId: "missingType" })
      },
    }
  },
}
