import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
    plugins: [
        // Reads cloudflare.config.ts (the cf plugin beta has no configPath).
        cloudflare({ viteEnvironment: { name: "ssr" } }),
        tailwindcss(),
        tanstackStart({
            srcDirectory: "app",
        }),
        viteReact(),
    ],
    server: {
        port: 3000,
    },
    // @jsquash/avif ships a worker that uses dynamic imports for
    // multi-threaded encoding; vite's worker bundler defaults to IIFE which
    // doesn't support code-splitting, so switch the worker output to ESM.
    worker: {
        format: "es",
    },
    resolve: {
        // `~/*` from tsconfig.json.
        tsconfigPaths: true,
    },
    // @jsquash/avif ships WASM that vite's dep optimizer can't relocate
    // (results in 404 for `avif_enc.wasm`). Skip pre-bundling so the lib
    // resolves the wasm relative to its own package URL.
    optimizeDeps: {
        exclude: ["@jsquash/avif"],
    },
});
