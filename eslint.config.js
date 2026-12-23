import js from "@eslint/js";
import globals from "globals";
export default [
  js.configs.recommended,
  {
    files: ["services/**/*.js", "tests/**/*.js", "infra/**/*.js"],
    languageOptions: { globals: globals.node },
  },
  { files: ["apps/**/*.js"], languageOptions: { globals: globals.browser } },
];
