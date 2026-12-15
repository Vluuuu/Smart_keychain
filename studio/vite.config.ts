import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const embedded = mode === 'embedded' || process.env.VITE_VLUU_EMBEDDED === '1';

  return {
    // Relative base so the same static build can be served from the device AP
    // (or any sub-path) without rewriting asset URLs.
    base: './',
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
    },
    preview: {
      host: '127.0.0.1',
      port: 4173,
      strictPort: true,
    },
    build: {
      outDir: embedded ? 'dist-embedded' : 'dist',
      target: 'es2022',
      sourcemap: false,
      assetsInlineLimit: 4096,
      cssCodeSplit: false,
      copyPublicDir: !embedded,
      ...(embedded
        ? {
            rollupOptions: {
              output: {
                // Keep LittleFS paths <= 31 chars for ESP32 tool-mklittlefs compatibility.
                entryFileNames: 'assets/app-[hash].js',
                chunkFileNames: 'assets/c-[hash].js',
                assetFileNames: 'assets/a-[hash][extname]',
              },
            },
          }
        : {}),
    },
    ...(embedded
      ? {
          worker: {
            format: 'es' as const,
            rollupOptions: {
              output: {
                entryFileNames: 'assets/w-[hash].js',
                chunkFileNames: 'assets/wc-[hash].js',
                assetFileNames: 'assets/wa-[hash][extname]',
              },
            },
          },
        }
      : {}),
    test: {
      environment: 'jsdom',
      setupFiles: ['./tests/setup.ts'],
      include: ['tests/unit/**/*.test.{ts,tsx}'],
      css: false,
      restoreMocks: true,
      clearMocks: true,
    },
  };
});
