import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/node_modules/**", "**/out/**", "**/demo-out/**", "coverage/**", ".scratch/**", "recordings/**", ".claude/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.mjs", "**/*.js"],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    // Scripts injected into web pages (recorder overlay) run in the browser, not Node.
    files: ["packages/*/injected/**/*.js"],
    languageOptions: { globals: { ...globals.browser }, sourceType: "script" },
  },
  {
    // CODING_STANDARDS.md, the parts a tool can check: shallow nesting, short functions, few parameters, clear over clever.
    // Packages are added here as they are rewritten (spec #20); the last ticket makes it cover every package.
    files: [
      "packages/dsl/src/**/*.ts",
      "packages/settings/src/**/*.ts",
      "packages/compiler/src/**/*.ts",
      "packages/tutorial/src/**/*.ts",
      "packages/executor/src/**/*.ts",
      "packages/recordings/src/**/*.ts",
      "packages/recorder/src/**/*.ts",
    ],
    rules: {
      "max-depth": ["error", 2],
      "max-params": ["error", 3],
      "max-lines-per-function": ["error", { max: 40, skipBlankLines: true, skipComments: true }],
      "no-nested-ternary": "error",
      "max-len": ["error", { code: 140, ignoreStrings: true, ignoreTemplateLiterals: true, ignoreComments: true, ignoreRegExpLiterals: true, ignoreUrls: true }],
      "no-empty": ["error", { allowEmptyCatch: false }],
      "@typescript-eslint/no-empty-function": "error",
    },
  },
);
