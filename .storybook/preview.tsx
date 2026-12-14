import type { Preview } from '@storybook/react-vite';
import { spyOn } from 'storybook/test';
import { MINIMAL_VIEWPORTS } from 'storybook/viewport';
import '@fontsource-variable/inter';
import '../src/tokens/build/tokens.css';
import '../src/ui/global.css';

export default {
  initialGlobals: { theme: 'dark' },
  parameters: {
    viewport: {
      options: {
        ...MINIMAL_VIEWPORTS,
        shortPhone: { name: 'Short phone', styles: { width: '390px', height: '240px' } },
        menuPhone: { name: 'Phone (320 px high)', styles: { width: '390px', height: '320px' } },
        compactPhone: { name: 'Phone (640 px high)', styles: { width: '390px', height: '640px' } },
        tallPhone: { name: 'Phone (820 px high)', styles: { width: '390px', height: '820px' } },
        phone: { name: 'Phone (844 px high)', styles: { width: '390px', height: '844px' } },
        sidewaysPhone: { name: 'Sideways phone', styles: { width: '844px', height: '390px' } },
        belowSplit: { name: '819 px', styles: { width: '819px', height: '1180px' } },
        iPad: { name: 'iPad portrait', styles: { width: '820px', height: '1180px' } },
        iPadLandscape: { name: 'iPad landscape', styles: { width: '1180px', height: '820px' } },
        desktop: { name: 'Desktop', styles: { width: '1440px', height: '900px' } },
      },
    },
  },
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
    const root = canvasElement.ownerDocument.documentElement;
    const { style } = root;
    const fontSize = style.fontSize;
    const largeText = parameters.largeText === true;
    const reducedMotion = parameters.reducedMotion === true && import.meta.env.MODE === 'test'
      ? (await import('vitest/browser')).commands.setReducedMotion : undefined;
    await reducedMotion?.('reduce');
    const theme: unknown = globals.theme;
    root.dataset.theme = theme === 'light' || theme === 'system' ? theme : 'dark';
    if (largeText) style.fontSize = '150%';
    const touch = '(pointer: coarse) and (hover: none)';
    const match = window.matchMedia.bind(window);
    // The desktop runner supplies the viewport while this double supplies touch input.
    const touchShim = parameters.touchViewport === true && !match(touch).matches
      ? spyOn(window, 'matchMedia').mockImplementation(query => match(query.replace(touch + ' and ', ''))) : undefined;
    return async () => {
      delete root.dataset.theme;
      if (largeText) style.fontSize = fontSize;
      touchShim?.mockRestore();
      await reducedMotion?.('no-preference');
    };
  },
} satisfies Preview;
