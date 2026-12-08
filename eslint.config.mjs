import { createRequire } from "node:module";
const require = createRequire(new URL("./package.json", import.meta.url));
const js = require("@eslint/js");
const { defineConfig } = require("eslint/config");
const tseslint = require("typescript-eslint");
const globals = require("globals");

export default defineConfig(
  { ignores: ["**/node_modules/**", "**/.runtime/**", "lib/**", "compute/**"] },
  {
    files: ["host/**/*.js", "shared/**/*.js", "*.mjs", "eslint.config.mjs", "scripts/check-*.mjs", "scripts/lint.mjs", "tests/**/*.mjs"],
    extends: [js.configs.recommended],
    languageOptions: { globals: globals.node },
    rules: {
      "no-unused-vars": ["error", { args: "none", caughtErrors: "none", varsIgnorePattern: "^_" }],
    },
  },
  {
    files: ["client/**/*.{ts,tsx}"],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    languageOptions: { globals: globals.browser },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { args: "none", caughtErrors: "none", varsIgnorePattern: "^_" }],
    },
  },
);
