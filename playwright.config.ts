import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:4173/scout-next/';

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
    command: 'npm run build && vite preview --host 127.0.0.1 --port 4173 --strictPort',
    url: baseURL,
  },
});
