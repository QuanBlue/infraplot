import { renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const outDir = resolve(import.meta.dirname, "dist-landing");

export default defineConfig({
  base: "./",
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "finalize-landing-dist",
      closeBundle() {
        renameSync(resolve(outDir, "landing.html"), resolve(outDir, "index.html"));
        writeFileSync(resolve(outDir, "CNAME"), "infraplot.thanhquan.dev\n");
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
