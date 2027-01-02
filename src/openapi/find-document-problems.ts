import { OpenAPIObject } from "@nestjs/swagger"

type JsonObject = Record<string, unknown>

const HTTP_METHODS = [
  "get",
  "put",
  "post",
  "delete",
  "options",
  "head",
  "patch",
  "trace",
  "search",
]

const SHAPE_KEYWORDS = [
  "additionalProperties",
  "$ref",
  "oneOf",
  "anyOf",
  "allOf",
  "enum",
  "const",
]

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const entries = (value: unknown) =>
  isObject(value) ? Object.entries(value) : []

// What Nest references for a query property typed as a plain object.
const OBJECT_CONSTRUCTOR_REF = "#/components/schemas/Object"

function isBareObject(schema: JsonObject): boolean {
  if (schema.$ref === OBJECT_CONSTRUCTOR_REF) return true
  return (
    [schema.type].flat().includes("object") &&
    entries(schema.properties).length === 0 &&
    SHAPE_KEYWORDS.every((keyword) => schema[keyword] === undefined)
  )
}

function findBareProperties(
  node: unknown,
  path: string,
  inProperty = false,
): string[] {
  if (!isObject(node)) return []
  if (inProperty && isBareObject(node)) return [path]

  return [
    ...entries(node.properties).flatMap(([name, property]) =>
      findBareProperties(property, `${path}.${name}`, true),
    ),
    ...findBareProperties(node.items, `${path}[]`, inProperty),
    ...findBareProperties(node.additionalProperties, `${path}{}`, inProperty),
    ...["allOf", "oneOf", "anyOf"].flatMap((keyword) =>
      [node[keyword] ?? []]
        .flat()
        .flatMap((schema) => findBareProperties(schema, path, inProperty)),
    ),
  ]
}

const contentSchemas = (host: unknown): unknown[] =>
  isObject(host)
    ? entries(host.content).map(([, media]) => (media as JsonObject).schema)
    : []

const bareObjectProblem = (path: string) =>
  `${path} is an object without a shape: give the property a DTO type, or declare a free-form object with @ApiProperty({ type: "object", additionalProperties: true })`

export function findDocumentProblems(document: OpenAPIObject): string[] {
  const operations = Object.entries(document.paths).flatMap(([path, item]) =>
    entries(item)
      .filter(([method]) => HTTP_METHODS.includes(method))
      .map(([method, operation]) => ({
        name: `${method.toUpperCase()} ${path}`,
        operation: operation as JsonObject,
      })),
  )

  const defaultResponses = operations
    .filter(
      ({ operation }) =>
        isObject(operation.responses) && "default" in operation.responses,
    )
    .map(
      ({ name }) =>
        `${name} has a \`default\` response: give every @ApiResponse() a status`,
    )

  const bareProperties = [
    ...entries(document.components?.schemas).flatMap(([name, schema]) =>
      findBareProperties(schema, name),
    ),
    ...operations.flatMap(({ name, operation }) => [
      ...Object.values(operation.parameters ?? []).flatMap(
        (parameter: JsonObject) =>
          findBareProperties(
            parameter.schema,
            `${name} parameter ${String(parameter.name)}`,
            true,
          ),
      ),
      ...contentSchemas(operation.requestBody).flatMap((schema) =>
        findBareProperties(schema, `${name} body`),
      ),
      ...entries(operation.responses).flatMap(([status, response]) =>
        contentSchemas(response).flatMap((schema) =>
          findBareProperties(schema, `${name} ${status} response`),
        ),
      ),
    ]),
  ]

  return [
    ...defaultResponses,
    ...[...new Set(bareProperties)].map(bareObjectProblem),
  ]
}
