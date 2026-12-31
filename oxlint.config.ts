import { base, jest, typeAware } from "@akli-dev/oxlint-config";
import { defineConfig } from "oxlint";

export default defineConfig({
  extends: [base, typeAware, jest],
  plugins: [],
  env: { node: true },
  ignorePatterns: ["functions/dist/**", "coverage/**", "jest.config.js", "jest.contract.config.js"],
  rules: {
    "no-await-in-loop": "off",
  },
});
