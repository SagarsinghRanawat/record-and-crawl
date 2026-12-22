import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/dist/**", "plugin/server/main.js", "plugin/injected/**", "**/node_modules/**", "**/out/**", "**/demo-out/**", "coverage/**", ".scratch/**", "recordings/**", ".claude/**"] },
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
    // Every package's source. A violation is fixed, never disabled.
    files: ["packages/*/src/**/*.ts"],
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
