import { spawnSync } from "node:child_process"
import { join } from "node:path"

const ROOT = join(__dirname, "../..")

it("works in a Jest run with `injectGlobals: false`", () => {
  const { status, stderr } = spawnSync(
    process.execPath,
    [
      join(ROOT, "node_modules/jest/bin/jest.js"),
      "--injectGlobals=false",
      "--testRegex=without-globals\\.fixture\\.ts$",
    ],
    { cwd: ROOT, encoding: "utf8" },
  )

  expect(stderr).toContain("1 passed, 1 total")
  expect(status).toBe(0)
}, 30_000)
