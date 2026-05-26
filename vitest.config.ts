import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "path";

const championSnapshotFixture = path.resolve(
  __dirname,
  "src/test/fixtures/championSnapshotWeights.fixture.ts",
);

export default defineConfig({
  plugins: [
    {
      name: "champion-snapshot-test-fixture",
      enforce: "pre",
      resolveId(id, importer) {
        if (
          id === "./championSnapshotWeights.json" &&
          importer?.endsWith("/src/lib/ai/championSnapshot.ts")
        ) {
          return championSnapshotFixture;
        }
      },
    },
    react(),
  ],
  test: {
    environment: "happy-dom",
    environmentMatchGlobs: [["convex/**/*.test.ts", "edge-runtime"]],
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}", "convex/**/*.test.ts"],
    testTimeout: 180_000,
  },
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
});
