import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  base: process.env.VITE_BASE_PATH || "/news/",
  plugins: [react()],
  server: {
    port: 5174,
    proxy: {
      "/news/api": {
        target: "http://127.0.0.1:8080",
        rewrite: (p) => p.replace(/^\/news/, ""),
      },
      "/news/media": {
        target: "http://127.0.0.1:8080",
        rewrite: (p) => p.replace(/^\/news/, ""),
      },
    },
  },
});
