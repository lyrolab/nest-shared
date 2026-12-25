import { lyrolabNest } from "@lyrolab/nest-shared/oxlint"
import { defineConfig } from "oxlint"

export default defineConfig(
  lyrolabNest({
    ignores: ["src/database/fixtures/**/*.cjs"],
    overrides: [
      {
        files: ["src/eslint/**/*.spec.ts"],
        rules: {
          "typescript/no-require-imports": "off",
          "typescript/no-unsafe-assignment": "off",
          "typescript/no-unsafe-member-access": "off",
        },
      },
    ],
  }),
)
