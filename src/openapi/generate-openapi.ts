import { DynamicModule, INestApplication, Type } from "@nestjs/common"
import { NestFactory } from "@nestjs/core"
import { OpenAPIObject } from "@nestjs/swagger"
import { mkdirSync, writeFileSync } from "fs"
import { dirname, join } from "path"
import { findDocumentProblems } from "./find-document-problems"
import {
  findUnguardedRoutes,
  GlobalGuardOptions,
} from "./find-unguarded-routes"
import {
  createOpenApiDocument,
  OpenApiDocumentOptions,
} from "./openapi-document"

export type GenerateOpenApiOptions = OpenApiDocumentOptions &
  GlobalGuardOptions & {
    outputPath?: string
    preview?: boolean
    /** What `main.ts` sets on the application and the document depends on: global prefix, versioning, global guards. */
    configure?: (app: INestApplication) => void
  }

export async function generateOpenApi(
  appModule: Type | DynamicModule,
  options: GenerateOpenApiOptions = {},
): Promise<OpenAPIObject> {
  const {
    outputPath = join(process.cwd(), "openapi.json"),
    preview = true,
    configure,
    factoryGuardsControlAccess,
    ...documentOptions
  } = options
  // Preview mode registers controllers for metadata scanning without
  // instantiating providers, so no database, Redis or external API is touched.
  const app = await NestFactory.create(appModule, {
    preview,
    logger: false,
    // Nest otherwise aborts the process on a boot error, which the disabled logger hides.
    abortOnError: false,
  })

  try {
    configure?.(app)
    const document = createOpenApiDocument(app, documentOptions)
    const problems = [
      ...findUnguardedRoutes(app, { factoryGuardsControlAccess }),
      ...findDocumentProblems(document),
    ]
    if (problems.length > 0) {
      throw new Error(
        `Invalid OpenAPI document:\n${problems.map((problem) => `- ${problem}`).join("\n")}`,
      )
    }

    mkdirSync(dirname(outputPath), { recursive: true })
    writeFileSync(outputPath, JSON.stringify(document, null, 2), {
      encoding: "utf8",
    })
    return document
  } finally {
    await app.close()
  }
}
