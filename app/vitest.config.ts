import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Tests run in happy-dom without the Worker and Start plugins: they exercise
// components, hooks and plain modules, not the server runtime.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: "happy-dom",
    include: ["src/**/*.test.{ts,tsx}", "tests/**/*.test.{ts,tsx}"],
    passWithNoTests: true,
    css: false,
    setupFiles: ["tests/helpers/simulationByDefault.ts"],
  },
});
