module.exports = {
  testEnvironment: "node",
  roots: ["<rootDir>/test", "<rootDir>/functions"],
  testMatch: ["**/*.test.ts"],
  testPathIgnorePatterns: ["/node_modules/", "\\.contract\\.test\\.ts$"],
  // @akli-dev/paper-plane is ESM-only and exports only an `import` condition,
  // which Jest's CommonJS resolver skips: point it at the entry file and
  // compile the package's JavaScript to CommonJS like our own code.
  moduleNameMapper: {
    "^@akli-dev/paper-plane$": "<rootDir>/node_modules/@akli-dev/paper-plane/dist/index.js",
  },
  transformIgnorePatterns: [
    "/node_modules/(?!(\\.pnpm/@akli-dev\\+paper-plane@[^/]+/node_modules/)?@akli-dev/paper-plane/)",
  ],
  transform: {
    "^.+\\.tsx?$": "ts-jest",
    "^.+/@akli-dev/paper-plane/.+\\.js$": ["ts-jest", { tsconfig: { allowJs: true } }],
  },
};
