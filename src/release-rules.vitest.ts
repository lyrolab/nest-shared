import { readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, it } from "vitest"

type Analyzer = {
  analyzeCommits: (config: object, context: object) => Promise<string | null>
}

// A variable, because TypeScript finds no declarations for the package.
const ANALYZER: string = "@semantic-release/commit-analyzer"
const root = join(__dirname, "..")
const { preset, releaseRules } = JSON.parse(
  readFileSync(join(root, ".releaserc.json"), "utf8"),
) as { preset: string; releaseRules: object[] }

async function release(message: string) {
  const { analyzeCommits } = (await import(ANALYZER)) as Analyzer
  return analyzeCommits(
    { preset, releaseRules },
    { cwd: root, commits: [{ hash: "0", message }], logger: { log() {} } },
  )
}

it.each([
  ["feat: add a check (#1)\n\nBREAKING CHANGE: it fails.", "major"],
  ["fix: tighten a check\n\nBREAKING CHANGE: it fails.", "major"],
  ["feat: add a check", "minor"],
  ["fix: tighten a check", "patch"],
])("releases %j as %s", async (message, type) => {
  await expect(release(message)).resolves.toBe(type)
})
