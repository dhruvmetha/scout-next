import { resolve } from 'node:path';
import { storybookTest } from '@storybook/addon-vitest/vitest-plugin';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

declare module 'vitest/browser' {
  interface BrowserCommands {
    blockOffOriginRequests: () => Promise<void>;
    resetStoryMotion: () => Promise<void>;
  }
}

const results = 'node_modules/.cache/scout-story-results';

export default defineConfig({
  optimizeDeps: { include: ['@storybook/addon-a11y', '@storybook/react-vite', 'react-dom'] },
  plugins: [storybookTest({ tags: { include: [] } })],
  test: {
    api: { host: '127.0.0.1', allowWrite: true },
    update: 'none',
    attachmentsDir: results,
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [
        { browser: 'chromium' },
        { browser: 'webkit', provider: playwright({ contextOptions: { hasTouch: true } }) },
      ],
      commands: {
        async blockOffOriginRequests({ context, page }) {
          const origin = new URL(page.url());
          await context.route((url) => url.origin !== origin.origin, (route) => route.abort('blockedbyclient'));
          await context.routeWebSocket((url) => url.host !== origin.host, (socket) => socket.close());
        },
        resetStoryMotion: ({ page }) => page.emulateMedia({ reducedMotion: null }),
      },
      screenshotDirectory: results,
      expect: {
        toMatchScreenshot: {
          resolveScreenshotPath: ({ root, arg, ext, browserName }) =>
            resolve(root, 'tests/stories/__screenshots__', `${arg.replace('/', '--')}-${browserName}${ext}`),
          resolveDiffPath: ({ root, attachmentsDir, arg, ext, browserName }) =>
            resolve(root, attachmentsDir, `${arg.replace('/', '--')}-${browserName}${ext}`),
        },
      },
    },
    setupFiles: ['.storybook/vitest.setup.ts'],
  },
});
