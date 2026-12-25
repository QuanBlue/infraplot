import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The address /assets belongs to the devices screen, so built files live in /static.
  plugins: [react(), tailwindcss()],
  build: { assetsDir: "static", chunkSizeWarningLimit: 700 },
  server: { port: 5180, proxy: { "/api": "http://127.0.0.1:8200" } },
  test: { environment: "jsdom" },
});
