import fs from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import wasm from 'vite-plugin-wasm';

// Plugin to remove crossorigin attribute for Tauri compatibility
function removeCrossOriginPlugin() {
  return {
    name: 'remove-crossorigin',
    transformIndexHtml(html: string) {
      return html.replace(/\s*crossorigin\s*/g, ' ');
    },
  };
}

/**
 * The two endpoints `bun run profile:reader` (`scripts/profile-reader.mjs`) talks to,
 * served by `vite preview --mode profile` only: the scenario the in-app probe runs
 * (`READER_PROFILE_CONFIG`), and an NDJSON sink for what it records (`READER_PROFILE_LOG`).
 */
function readerProfilePlugin(): Plugin {
  return {
    name: 'reader-profile',
    configurePreviewServer(server) {
      server.middlewares.use('/__profile/config', (_request, response) => {
        response.setHeader('Content-Type', 'application/json');
        response.end(process.env.READER_PROFILE_CONFIG ?? '{}');
      });
      server.middlewares.use('/__profile/log', (request, response) => {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () => {
          const logPath = process.env.READER_PROFILE_LOG;
          if (logPath) fs.appendFileSync(logPath, Buffer.concat(chunks).toString('utf8') + '\n');
          response.end();
        });
      });
    },
  };
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  // `vite build --mode profile`: React's profiling build, so `<Profiler>` reports commits in
  // production, and `main.jsx` loads the Reader probe. Output goes to its own directory so a
  // profile bundle never reaches `tauri build`.
  const profile = mode === 'profile';
  return {
    plugins: [
      wasm(),
      react(),
      removeCrossOriginPlugin(),
      ...(profile ? [readerProfilePlugin()] : []),
    ],

    // Use relative paths for Tauri production builds
    base: './',

    // Resolve configuration for module imports
    resolve: {
      alias: [
        { find: '@', replacement: path.resolve(import.meta.dirname, './src') },
        ...(profile ? [{ find: /^react-dom\/client$/, replacement: 'react-dom/profiling' }] : []),
      ],
    },

    // Define process.env.NODE_ENV for compatibility with existing code
    define: {
      'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV || 'production'),
    },

    // Tauri expects a specific dev server configuration
    server: {
      port: 5174,
      strictPort: true,
      watch: {
        // Tell Vite to watch the entire src directory
        ignored: ['**/node_modules/**', '**/src-tauri/**'],
      },
    },

    // Tauri uses a different build target
    build: {
      outDir: profile ? 'dist-profile' : 'dist',
      // Tauri injects its API, so we need to ensure compatibility
      // Using es2022 for top-level await support
      target: ['es2022', 'chrome100', 'safari15'],
      // Don't minify for easier debugging during development
      minify: !process.env.TAURI_DEBUG ? true : false,
      // Always generate sourcemaps for debugging
      sourcemap: true,
      // Disable crossorigin attribute for Tauri compatibility
      cssCodeSplit: true,
      // Disable manual chunk splitting to avoid circular dependency issues
      rollupOptions: {
        output: {
          // Let Vite handle chunking automatically
          // Preserve WASM file names (no hashing) to match wasm-pack generated code
          assetFileNames: (assetInfo) => {
            if (assetInfo.name && assetInfo.name.endsWith('.wasm')) {
              return 'assets/[name][extname]';
            }
            return 'assets/[name]-[hash][extname]';
          },
        },
      },
    },

    // Prevent Vite from obscuring Rust errors
    clearScreen: false,

    // Environment prefix for client-side environment variables
    envPrefix: ['VITE_', 'TAURI_'],
  };
});
