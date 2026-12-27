import { SOLID_INLINE_DEPS } from "@kolu/solid-test-setup/vitest";
import solid from "@solidjs/vite-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The Solid JSX transform, which also resolves Solid's development build:
  // the component test runs real bindings and is judged on Solid's dev
  // diagnostics.
  plugins: [solid()],
  test: {
    environment: "happy-dom",
    include: ["src/**/*.test.tsx"],
    // Fails a test on any Solid dev diagnostic (`@kolu/solid-test-setup`).
    setupFiles: ["@kolu/solid-test-setup/setup"],
    server: { deps: { inline: [...SOLID_INLINE_DEPS] } },
  },
});
