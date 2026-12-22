import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: ["packages/engine", "packages/server", "packages/web"],
    coverage: {
      provider: "v8",
      include: ["packages/*/src/**"],
      exclude: ["**/__tests__/**", "**/*.d.ts"],
      reporter: ["text-summary", "html"],
    },
  },
});
