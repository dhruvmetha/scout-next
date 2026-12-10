import { resolve } from 'node:path';
import type { CDPSession, Page } from '@playwright/test';
import { storybookTest } from '@storybook/addon-vitest/vitest-plugin';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

declare module 'vitest/browser' {
  interface BrowserCommands {
    blockOffOriginRequests: () => Promise<void>;
    resetStoryMotion: () => Promise<void>;
    setStoryTouch: (enabled: boolean) => Promise<void>;
  }
}

const results = 'node_modules/.cache/scout-story-results';
// Chromium drops touch emulation when the CDP session detaches.
const touchSessions = new WeakMap<Page, CDPSession>();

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
        { browser: 'webkit' },
        { browser: 'webkit', name: 'webkit-touch', provider: playwright({ contextOptions: { hasTouch: true } }) },
      ],
      commands: {
        async blockOffOriginRequests({ context, page }) {
          const origin = new URL(page.url());
          await context.route((url) => url.origin !== origin.origin, (route) => route.abort('blockedbyclient'));
          await context.routeWebSocket((url) => url.host !== origin.host, (socket) => socket.close());
        },
        resetStoryMotion: ({ page }) => page.emulateMedia({ reducedMotion: null }),
        async setStoryTouch({ context, page }, enabled: boolean) {
          if (enabled) {
            const session = await context.newCDPSession(page);
            await session.send('Emulation.setTouchEmulationEnabled', { enabled: true });
            touchSessions.set(page, session);
          } else {
            await touchSessions.get(page)?.detach();
            touchSessions.delete(page);
          }
        },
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
