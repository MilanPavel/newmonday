import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const API = `http://127.0.0.1:${process.env["NEWMONDAY_PORT"] ?? "4747"}`;

export default defineConfig({
  root: "web",
  plugins: [react()],
  server: { proxy: { "/api": API } },
  build: { outDir: "dist", emptyOutDir: true, sourcemap: false },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["src/test-setup.ts"],
    testTimeout: 20_000,
  },
});
