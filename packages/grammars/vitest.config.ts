import { defineConfig } from "vitest/config";
import { grammarsAlias } from "./src/vite";

export default defineConfig({
  resolve: { alias: grammarsAlias() },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});
