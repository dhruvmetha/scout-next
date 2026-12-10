import { defineConfig } from '@playwright/test';

// Parallel worktrees each pass their own SCOUT_E2E_PORT; CI uses 4173.
const port = process.env.SCOUT_E2E_PORT ?? '4173';
const baseURL = `http://127.0.0.1:${port}/scout-next/`;

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  outputDir: 'node_modules/.cache/playwright',
  use: { baseURL },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
  webServer: {
    command: [
      'SCOUT_BUILD_IDENTITY=preview npm run build -- --outDir .tmp/w45-preview',
      'SCOUT_BUILD_IDENTITY=production npm run build -- --outDir .tmp/w45-production',
      `SCOUT_BUILD_IDENTITY=preview vite preview --outDir .tmp/w45-preview --host 127.0.0.1 --port ${port} --strictPort`,
    ].join(' && '),
    url: baseURL,
  },
});
