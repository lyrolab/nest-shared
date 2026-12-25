import { lyrolabNest } from "@lyrolab/nest-shared/oxlint"
import { defineConfig } from "oxlint"

export default defineConfig(
  lyrolabNest({
    ignores: ["src/database/fixtures/**/*.cjs"],
    rules: {
      // Oxlint defaults skip names starting with "_" and values used only in `typeof` types.
      "no-unused-vars": [
        "error",
        {
          varsIgnorePattern: "^$",
          argsIgnorePattern: "^$",
          caughtErrorsIgnorePattern: "^$",
          reportVarsOnlyUsedAsTypes: true,
        },
      ],
      // Oxlint has no `no-octal`, and TypeScript scripts parse octal literals.
      "lyrolab/restricted-syntax": [
        "error",
        {
          selector: "Literal[raw=/^0[0-9]/]",
          message: "Octal literals are not allowed.",
        },
      ],
      // Role metadata can hold a non-array at runtime: the length check keeps it a 403.
      "unicorn/no-useless-length-check": "off",
    },
    overrides: [
      {
        files: ["**/*.e2e-spec.ts"],
        rules: { "typescript/unbound-method": "error" },
      },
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
