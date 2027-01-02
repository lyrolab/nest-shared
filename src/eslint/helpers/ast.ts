// Type-only imports: the Oxlint plugin loads these rules in projects that do not install
// ESLint, which `@typescript-eslint/utils` requires at runtime.
import type { AST_NODE_TYPES, TSESTree } from "@typescript-eslint/utils"

type NodeOf<T extends `${AST_NODE_TYPES}`> = {
  [K in AST_NODE_TYPES]: `${K}` extends T
    ? Extract<TSESTree.Node, { type: K }>
    : never
}[AST_NODE_TYPES]

export function isNode<T extends `${AST_NODE_TYPES}`>(
  node: TSESTree.Node | null | undefined,
  type: T,
): node is NodeOf<T> {
  return String(node?.type) === type
}

export type ImportedSymbol = { source: string; name: string }

const NAMESPACE = "*"

/** Resolves local names, aliases and namespace members to what the file imports. */
export class FileImports {
  private readonly symbols = new Map<string, ImportedSymbol>()

  constructor(program: TSESTree.Program) {
    for (const statement of program.body) {
      if (!isNode(statement, "ImportDeclaration")) continue
      const source = statement.source.value
      for (const specifier of statement.specifiers) {
        if (isNode(specifier, "ImportNamespaceSpecifier")) {
          this.symbols.set(specifier.local.name, { source, name: NAMESPACE })
        } else if (isNode(specifier, "ImportSpecifier")) {
          const { imported } = specifier
          const name = isNode(imported, "Identifier")
            ? imported.name
            : imported.value
          this.symbols.set(specifier.local.name, { source, name })
        }
      }
    }
  }

  resolve(node: TSESTree.Node): ImportedSymbol | undefined {
    if (isNode(node, "Identifier")) return this.symbols.get(node.name)
    if (
      !isNode(node, "MemberExpression") ||
      !isNode(node.object, "Identifier") ||
      !isNode(node.property, "Identifier")
    ) {
      return undefined
    }
    const namespace = this.symbols.get(node.object.name)
    return namespace?.name === NAMESPACE
      ? { source: namespace.source, name: node.property.name }
      : undefined
  }

  resolveDecorator({
    expression,
  }: TSESTree.Decorator): ImportedSymbol | undefined {
    return this.resolve(
      isNode(expression, "CallExpression") ? expression.callee : expression,
    )
  }
}

export function findProperty(
  object: TSESTree.Node | undefined,
  name: string,
): TSESTree.Property | undefined {
  if (!isNode(object, "ObjectExpression")) return undefined
  return object.properties.find(
    (property): property is TSESTree.Property =>
      isNode(property, "Property") &&
      !property.computed &&
      (isNode(property.key, "Identifier")
        ? property.key.name === name
        : isNode(property.key, "Literal") && property.key.value === name),
  )
}
