import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // The 16x16 board takes seconds to prove and has thousands of constraints to evaluate.
    testTimeout: 600_000,
    hookTimeout: 600_000,
  },
});
