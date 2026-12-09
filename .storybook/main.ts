import type { StorybookConfig } from '@storybook/react-vite';

export default {
  framework: '@storybook/react-vite',
  stories: ['../tests/stories/**/*.stories.tsx'],
  addons: ['@storybook/addon-vitest'],
  core: {
    disableTelemetry: true,
    builder: {
      name: '@storybook/builder-vite',
      // Keep the app's HTML plugin and reader entry out of the catalogue.
      options: { viteConfigPath: null },
    },
  },
} satisfies StorybookConfig;
