import type { TSESLint, TSESTree } from "@typescript-eslint/utils"
import { FileImports, findProperty, isNode } from "../helpers/ast"

const ATTRIBUTABLE_CALLS = new Set([
  "generateText",
  "streamText",
  "embed",
  "embedMany",
])

const OBJECT_CALLS = new Map([
  ["generateObject", "generateText"],
  ["streamObject", "streamText"],
])

const spreadsAiAttribution = (
  options: TSESTree.Node | undefined,
  imports: FileImports,
) =>
  isNode(options, "ObjectExpression") &&
  options.properties.some((property) => {
    if (
      !isNode(property, "SpreadElement") ||
      !isNode(property.argument, "CallExpression")
    ) {
      return false
    }
    const helper = imports.resolve(property.argument.callee)
    return (
      helper?.source === "@lyrolab/nest-shared/ai" &&
      helper.name === "aiAttribution"
    )
  })

const isAttributed = (
  options: TSESTree.Node | undefined,
  imports: FileImports,
) => {
  const telemetry = findProperty(options, "telemetry")
  const runtimeContext = findProperty(options, "runtimeContext")
  if (!telemetry && !runtimeContext) {
    return spreadsAiAttribution(options, imports)
  }
  const includesActor = findProperty(
    findProperty(telemetry?.value, "includeRuntimeContext")?.value,
    "actor",
  )?.value
  return Boolean(
    findProperty(telemetry?.value, "functionId") &&
    isNode(includesActor, "Literal") &&
    includesActor.value === true &&
    findProperty(runtimeContext?.value, "actor"),
  )
}

export const requireAiAttribution: TSESLint.RuleModule<
  "missing" | "objectCall"
> = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Every AI SDK call must say what it is for (`telemetry.functionId`) and who it is for (`runtimeContext.actor`).",
    },
    messages: {
      missing:
        "Attribute this call: spread `...aiAttribution({ functionId, actor })` into the options written at the call.",
      objectCall:
        "`{{ name }}` has no `runtimeContext`, so it cannot carry its actor. Use `{{ replacement }}` with `output: Output.object({ schema })`.",
    },
    schema: [],
  },
  defaultOptions: [],
  create(context) {
    const imports = new FileImports(context.sourceCode.ast)
    return {
      CallExpression(node) {
        const symbol = imports.resolve(node.callee)
        if (symbol?.source !== "ai") return
        const { name } = symbol
        const replacement = OBJECT_CALLS.get(name)
        if (replacement) {
          context.report({
            node,
            messageId: "objectCall",
            data: { name, replacement },
          })
        } else if (
          ATTRIBUTABLE_CALLS.has(name) &&
          !isAttributed(node.arguments[0], imports)
        ) {
          context.report({ node, messageId: "missing" })
        }
      },
    }
  },
}
