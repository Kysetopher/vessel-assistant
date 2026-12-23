import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// The frontend lives in app/; the build lands in dist/ (tauri.conf.json frontendDist). Dev port 1431.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  root: "app",
  base: "./", // glasshost serves the bundle itself (docs/glasshost.md)
  build: { outDir: "../dist", emptyOutDir: true },
  clearScreen: false,
  server: { port: 1431, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
});
