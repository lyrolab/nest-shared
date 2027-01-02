import { ESLint, Linter } from "eslint"
import * as tseslint from "typescript-eslint"
import { nestArchitecturePlugin } from "../eslint"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(__dirname, "../..")

const SAMPLE = `
import { IsString } from "class-validator"
import { Column } from "typeorm"

export class SampleDto {
  page = 1
  @IsString({ each: true }) tags: string[]
  @Column() count: number = 0
}

export const copy = (dto: SampleDto) => ({ ...dto })
export const codePoints = (text: string) => [...text].length
`

const SPREADS = `
class User { id: number = 1 }
const constant = "abc"
declare const union: "a" | "b"
declare const text: string
export const copy = { ...new User() }
export const literal = [..."abc"]
export const ofConstant = [...constant]
export const ofUnion = [...union]
export const ofString = [...text]
`

const SHADOWED_ATTRIBUTION = `
import { embed } from "ai"
import { aiAttribution as attribute } from "@lyrolab/nest-shared/ai"

export const attributed = () => embed({ ...attribute({}) })
export const shadowed = (attribute: () => object) =>
  embed({ ...attribute() })
`

describe("the built preset in the Oxlint CLI", () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(ROOT, "src/oxlint/.cli-"))
    writeFileSync(join(dir, "sample.dto.ts"), SAMPLE)
    writeFileSync(join(dir, "tsconfig.json"), `{ "include": ["*.ts"] }`)
    writeFileSync(
      join(dir, "oxlint.config.mts"),
      `import { lyrolabNest } from "@lyrolab/nest-shared/oxlint"
       export default lyrolabNest()`,
    )
  })

  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const runOxlint = () => {
    try {
      return execFileSync(
        process.execPath,
        [
          join(ROOT, "node_modules/oxlint/bin/oxlint"),
          "-c",
          join(dir, "oxlint.config.mts"),
          "--format=json",
          dir,
        ],
        { cwd: dir, encoding: "utf8" },
      )
    } catch (error) {
      return (error as { stdout: string }).stdout
    }
  }

  it("reports the same spreads as the type-checked ESLint config", async () => {
    const file = join(dir, "sample.dto.ts")
    writeFileSync(file, SPREADS)
    const { "@typescript-eslint/no-misused-spread": rule } =
      nestArchitecturePlugin.configs.recommendedTypeChecked.rules ?? {}
    const eslint = new ESLint({
      cwd: dir,
      overrideConfigFile: true,
      overrideConfig: {
        files: ["**/*.ts"],
        languageOptions: {
          parser: tseslint.parser as Linter.Parser,
          parserOptions: {
            project: "./tsconfig.json",
            tsconfigRootDir: dir,
          },
        },
        plugins: { "@typescript-eslint": tseslint.plugin as ESLint.Plugin },
        rules: { "@typescript-eslint/no-misused-spread": rule },
      },
    })

    const [{ messages }] = await eslint.lintFiles([file])
    const { diagnostics } = JSON.parse(runOxlint()) as {
      diagnostics: { labels: { span: { line: number } }[] }[]
    }

    const reported = [6, 7, 8, 9]
    expect(messages.map(({ line }) => line)).toEqual(reported)
    expect(
      diagnostics
        .map(({ labels }) => labels[0].span.line)
        .sort((a, b) => a - b),
    ).toEqual(reported)
  })

  it("resolves the attribution helper through its lexical scope", () => {
    writeFileSync(join(dir, "sample.dto.ts"), SHADOWED_ATTRIBUTION)
    writeFileSync(
      join(dir, "oxlint.config.mts"),
      `import { lyrolabNest } from "@lyrolab/nest-shared/oxlint"
       export default {
         extends: [lyrolabNest()],
         rules: { "lyrolab/require-ai-attribution": "error" },
       }`,
    )

    const { diagnostics } = JSON.parse(runOxlint()) as {
      diagnostics: { code: string; labels: { span: { line: number } }[] }[]
    }
    expect(
      diagnostics.map(({ code, labels }) => [code, labels[0].span.line]),
    ).toEqual([["lyrolab(require-ai-attribution)", 7]])
  })

  it("reports the NestJS rules and misused spreads", () => {
    const { diagnostics } = JSON.parse(runOxlint()) as {
      diagnostics: { code: string }[]
    }
    expect(diagnostics.map(({ code }) => code).sort()).toEqual([
      "lyrolab(dto-property-type-annotation)",
      "lyrolab(each-requires-is-array)",
      "lyrolab(no-persisted-property-initializer)",
      "typescript(no-misused-spread)",
    ])
  })
})
