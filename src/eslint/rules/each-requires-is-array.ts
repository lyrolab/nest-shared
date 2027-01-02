import type { TSESLint, TSESTree } from "@typescript-eslint/utils"
import { FileImports, findProperty, isNode } from "../helpers/ast"

const CLASS_VALIDATOR = "class-validator"

const validatesEach = ({ expression }: TSESTree.Decorator) =>
  isNode(expression, "CallExpression") &&
  expression.arguments.some((argument) => {
    const each = findProperty(argument, "each")?.value
    return isNode(each, "Literal") && each.value === true
  })

const isCollectionCheck = (
  decorator: TSESTree.Decorator,
  imports: FileImports,
) => {
  const name = imports.resolveDecorator(decorator)?.name
  if (name === "IsArray") return true
  if (name !== "IsInstance" || !isNode(decorator.expression, "CallExpression"))
    return false
  const type = decorator.expression.arguments[0]
  return isNode(type, "Identifier") && ["Set", "Map"].includes(type.name)
}

export const eachRequiresIsArray: TSESLint.RuleModule<"missingIsArray"> = {
  meta: {
    type: "problem",
    docs: {
      description:
        "A class-validator decorator with `each: true` needs `@IsArray()`, `@IsInstance(Set)` or `@IsInstance(Map)` on the same property.",
    },
    messages: {
      missingIsArray:
        "Add @IsArray() to this property, or @IsInstance(Set) or @IsInstance(Map): `each: true` validates a value that is not a collection as if it were one item, so a single value passes.",
    },
    schema: [],
  },
  defaultOptions: [],
  create(context) {
    const imports = new FileImports(context.sourceCode.ast)
    return {
      PropertyDefinition(node) {
        const validators = node.decorators.filter(
          (decorator) =>
            imports.resolveDecorator(decorator)?.source === CLASS_VALIDATOR,
        )
        const isCollection = validators.some((decorator) =>
          isCollectionCheck(decorator, imports),
        )
        const each = validators.find(validatesEach)
        if (each && !isCollection) {
          context.report({ node: each, messageId: "missingIsArray" })
        }
      },
    }
  },
}
