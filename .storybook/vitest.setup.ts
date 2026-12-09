import { beforeEach, expect } from 'vitest';

beforeEach(() => {
  expect(['localhost', '127.0.0.1', '[::1]']).toContain(location.hostname);
});
