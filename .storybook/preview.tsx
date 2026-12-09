import addonA11y from '@storybook/addon-a11y';
import { definePreview } from '@storybook/react-vite';
import '@fontsource-variable/inter';
import '../src/tokens/build/tokens.css';
import '../src/ui/global.css';

export default definePreview({
  addons: [addonA11y()],
  parameters: { a11y: { test: 'error', context: 'body' } },
  initialGlobals: { theme: 'dark' },
  globalTypes: {
    theme: {
      toolbar: {
        items: [
          { value: 'dark', title: 'Dark' },
          { value: 'light', title: 'Light' },
          { value: 'system', title: 'System' },
        ],
      },
    },
  },
  beforeEach: ({ canvasElement, globals }) => {
    const root = canvasElement.ownerDocument.documentElement;
    const fontSize = root.style.fontSize;
    const theme: unknown = globals.theme;
    root.dataset.theme = theme === 'light' || theme === 'system' ? theme : 'dark';
    return () => {
      delete root.dataset.theme;
      root.style.fontSize = fontSize;
    };
  },
});
