import addonA11y from '@storybook/addon-a11y';
import { definePreview } from '@storybook/react-vite';
import { spyOn } from 'storybook/test';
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
  beforeEach: async ({ canvasElement, globals, parameters }) => {
    const touch = parameters.touch === true;
    if (import.meta.env.MODE === 'test') globalThis.checkWebKitInput?.(touch);
    const root = canvasElement.ownerDocument.documentElement;
    const fontSize = root.style.fontSize;
    const theme: unknown = globals.theme;
    root.dataset.theme = theme === 'light' || theme === 'system' ? theme : 'dark';
    let restoreTouch: (() => void) | undefined;
    if (touch && !matchMedia('(pointer: coarse) and (hover: none)').matches) {
      if (import.meta.env.MODE === 'test') {
        const { commands } = await import('vitest/browser');
        await commands.setStoryTouch(true);
      } else {
        // Storybook's viewport control changes dimensions without emulating touch.
        const match = window.matchMedia.bind(window);
        const touchMedia = spyOn(window, 'matchMedia').mockImplementation((query) =>
          match(query.replace('(pointer: coarse) and (hover: none) and ', '')),
        );
        restoreTouch = () => { touchMedia.mockRestore(); };
      }
    }
    return () => {
      delete root.dataset.theme;
      root.style.fontSize = fontSize;
      restoreTouch?.();
    };
  },
});
