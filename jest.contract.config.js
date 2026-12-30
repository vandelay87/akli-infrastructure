const base = require("./jest.config");

module.exports = {
  ...base,
  roots: ["<rootDir>/functions"],
  testMatch: ["**/*.contract.test.ts"],
  testPathIgnorePatterns: ["/node_modules/"],
};
