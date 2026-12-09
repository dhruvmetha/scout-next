import type { Preview } from '@storybook/react-vite';
import '@fontsource-variable/inter';
import '../src/tokens/build/tokens.css';
import '../src/ui/global.css';

export default {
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
    const theme: unknown = globals.theme;
    root.dataset.theme = theme === 'light' || theme === 'system' ? theme : 'dark';
    return () => {
      delete root.dataset.theme;
    };
  },
} satisfies Preview;
