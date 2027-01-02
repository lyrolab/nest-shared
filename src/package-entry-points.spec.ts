import { readFileSync } from "node:fs"
import { join } from "node:path"

type PackageManifest = {
  exports: Record<string, { types: string }>
  peerDependenciesMeta: Record<string, { optional: boolean }>
  typesVersions: Record<string, Record<string, string[]>>
}

const manifest = JSON.parse(
  readFileSync(join(__dirname, "..", "package.json"), "utf8"),
) as PackageManifest

const withoutDotSlash = (path: string) => path.replace(/^\.\//, "")

// TypeScript's classic resolution (`moduleResolution: node10`, the default with
// `module: commonjs`) ignores `exports` and reads `typesVersions` instead.
describe("package entry points", () => {
  it("maps every exported subpath to the same declarations for classic resolution", () => {
    const fromExports = Object.fromEntries(
      Object.entries(manifest.exports).map(([subpath, { types }]) => [
        withoutDotSlash(subpath),
        [withoutDotSlash(types)],
      ]),
    )

    expect(manifest.typesVersions["*"]).toEqual(fromExports)
  })

  it("leaves TypeORM out of applications that do not use it", () => {
    expect(manifest.peerDependenciesMeta).toMatchObject({
      "@nestjs/typeorm": { optional: true },
      typeorm: { optional: true },
    })
  })
})
