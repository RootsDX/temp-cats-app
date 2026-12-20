import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  build: { assetsDir: "static" }, // keep /assets free for the SPA route
  plugins: [react(), VitePWA({
    registerType: "autoUpdate",
    manifest: { name: "CATS – Critical Asset Tracking System", short_name: "CATS", theme_color: "#0b1118", background_color: "#0b1118", display: "standalone", start_url: "/",
      icons: [{ src: "icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any maskable" }] },
    workbox: { globPatterns: ["**/*.{js,css,html,svg,woff2}"], globIgnores: ["**/*-ext-*", "**/*vietnamese*", "**/*cyrillic*", "**/*greek*"], navigateFallback: "/index.html", navigateFallbackDenylist: [/^\/api/] },
  })],
  server: { port: 5173, proxy: { "/api": "http://localhost:4000" } },
});
