// Type-only imports: the Oxlint plugin loads these rules in projects that do not install
// ESLint, which `@typescript-eslint/utils` requires at runtime.
import type {
  AST_NODE_TYPES,
  TSESLint,
  TSESTree,
} from "@typescript-eslint/utils"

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
  constructor(private readonly sourceCode: Readonly<TSESLint.SourceCode>) {}

  resolve(node: TSESTree.Node): ImportedSymbol | undefined {
    if (isNode(node, "Identifier")) return this.resolveIdentifier(node)
    if (
      !isNode(node, "MemberExpression") ||
      !isNode(node.object, "Identifier") ||
      !isNode(node.property, "Identifier")
    ) {
      return undefined
    }
    const namespace = this.resolveIdentifier(node.object)
    return namespace?.name === NAMESPACE
      ? { source: namespace.source, name: node.property.name }
      : undefined
  }

  private resolveIdentifier(
    identifier: TSESTree.Identifier,
  ): ImportedSymbol | undefined {
    const specifier = this.findVariable(identifier)?.defs[0]?.node
    if (!isNode(specifier?.parent, "ImportDeclaration")) return undefined
    const source = specifier.parent.source.value
    if (isNode(specifier, "ImportNamespaceSpecifier")) {
      return { source, name: NAMESPACE }
    }
    if (!isNode(specifier, "ImportSpecifier")) return undefined
    const { imported } = specifier
    return {
      source,
      name: isNode(imported, "Identifier") ? imported.name : imported.value,
    }
  }

  private findVariable(identifier: TSESTree.Identifier) {
    let scope: TSESLint.Scope.Scope | null =
      this.sourceCode.getScope(identifier)
    while (scope) {
      const variable = scope.set.get(identifier.name)
      if (variable) return variable
      scope = scope.upper
    }
    return undefined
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
