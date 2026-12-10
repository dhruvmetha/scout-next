import { type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach } from 'vitest';

const mounts: { root: Root; container: HTMLElement }[] = [];

afterEach(() => {
  for (const { root, container } of mounts.splice(0)) {
    root.unmount();
    container.remove();
  }
});

export function mount(element: ReactNode) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  mounts.push({ root, container });
  root.render(element);
}
