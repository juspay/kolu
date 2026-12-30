import { grammarsAlias } from "@kolu/grammars/vite";
import { SOLID_INLINE_DEPS } from "@kolu/solid-test-setup/vitest";
import solid from "@solidjs/vite-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The Solid JSX transform, so a `.test.tsx` mounts the component and its
  // JSX compiles to real DOM on Solid's development build. Harmless for the
  // `.test.ts` files, which hold no JSX.
  plugins: [solid()],
  resolve: { alias: grammarsAlias() },
  test: {
    // sanitize.ts is an actual DOMPurify boundary. DOMPurify supports jsdom for
    // server-side policy tests; the production sanitizer and allowlist still
    // run unchanged (happy-dom does not implement DOMPurify's platform needs).
    // Both projects run under it: a component test asks which node a block
    // is, and that is the sanitizer's own output.
    environment: "jsdom",
    // Two projects, both inheriting this config, split by file name: a
    // `.test.ts` is pure (render, sanitize, the policy tables), and a
    // `.test.tsx` mounts `<Markdown>` and fails on any Solid dev diagnostic
    // (`@kolu/solid-test-setup`).
    projects: [
      {
        extends: true,
        test: {
          name: "component",
          include: ["src/**/*.test.tsx"],
          setupFiles: ["@kolu/solid-test-setup/setup"],
        },
      },
      {
        extends: true,
        test: {
          name: "pure",
          include: ["src/**/*.test.ts"],
        },
      },
    ],
    server: { deps: { inline: [...SOLID_INLINE_DEPS] } },
  },
});
