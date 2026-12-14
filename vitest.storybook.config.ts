import { storybookTest } from '@storybook/addon-vitest/vitest-plugin';
import { defineBrowserCommand, playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

declare module 'vitest/browser' {
  interface BrowserCommands {
    setReducedMotion: (value: 'reduce' | 'no-preference') => Promise<void>;
  }
}

export default defineConfig({
  plugins: [storybookTest()],
  test: {
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: 'chromium' }, { browser: 'webkit' }],
      commands: {
        setReducedMotion: defineBrowserCommand(({ page }, reducedMotion: 'reduce' | 'no-preference') =>
          page.emulateMedia({ reducedMotion })),
      },
    },
    setupFiles: ['.storybook/vitest.setup.ts'],
  },
});
