import { afterEach, beforeAll, beforeEach, expect, vi } from 'vitest';
import { commands, page, server } from 'vitest/browser';

declare module 'vitest' {
  interface TaskMeta {
    storyId?: string;
  }
}

declare global {
  var checkWebKitInput: ((touch: boolean) => void) | undefined;
}

beforeAll(async () => {
  expect(['localhost', '127.0.0.1', '[::1]']).toContain(location.hostname);
  await commands.blockOffOriginRequests();
});

beforeEach(async ({ expect, skip }) => {
  if (server.browser === 'webkit') {
    vi.stubGlobal('checkWebKitInput', (touch: boolean) => {
      if ((server.config.name === 'webkit-touch') !== touch) skip();
      const query = touch ? '(pointer: coarse) and (hover: none)' : '(pointer: fine) and (hover: hover)';
      expect(matchMedia(query).matches, query).toBe(true);
    });
  } else {
    await commands.setStoryTouch(false);
  }
  await commands.resetStoryMotion();
});

afterEach(async ({ task, expect }) => {
  const { storyId } = task.meta;
  if (task.result?.state !== 'pass' || !storyId) return;

  await document.fonts.ready;
  await Promise.all(Array.from(document.images, async (image) => {
    const { top, left, bottom, right } = image.getBoundingClientRect();
    if (bottom <= 0 || right <= 0 || top >= innerHeight || left >= innerWidth) return;
    if (image.checkVisibility({ visibilityProperty: true, opacityProperty: true })) {
      // An unavailable image is itself a reviewable fixture state.
      await image.decode().catch(() => {});
    }
  }));
  // Vitest collapses adjacent hyphens, so preserve the CSF separator as a path segment.
  await expect(page).toMatchScreenshot(storyId.replace('--', '/'));
});
