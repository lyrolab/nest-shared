import { lyrolabOxfmt } from "@lyrolab/nest-shared/oxfmt"
import { defineConfig } from "oxfmt"

export default defineConfig({
  ...lyrolabOxfmt,
  ignorePatterns: ["src/database/fixtures/**/*.cjs"],
})
