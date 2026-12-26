import { renameSync } from "node:fs";
import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const outDir = resolve(import.meta.dirname, "dist-landing");

export default defineConfig({
  base: "/infraplot/",
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "rename-landing-html",
      closeBundle() {
        renameSync(resolve(outDir, "landing.html"), resolve(outDir, "index.html"));
      },
    },
  ],
  build: {
    outDir,
    emptyOutDir: true,
    assetsDir: "static",
    rollupOptions: {
      input: resolve(import.meta.dirname, "landing.html"),
    },
  },
});
