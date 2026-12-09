import { readFileSync } from 'node:fs';

export const tokenSection = readFileSync(new URL('../../DESIGN.md', import.meta.url), 'utf8')
  .split(/^## /m).find((section) => section.startsWith('3. Tokens\n')) ?? '';

export function table(heading: string) {
  const section = tokenSection.split(/^### /m).find((section) => section.startsWith(`${heading}\n`));
  return (section ?? '').split('\n').filter((line) => line.startsWith('|')).slice(2)
    .map((line) => line.slice(1, -1).split('|').map((cell) => cell.trim()));
}

export function tokenValues(group: object): unknown {
  return Object.fromEntries(Object.entries(group).map(([role, token]: [string, unknown]) => {
    if (typeof token !== 'object' || token === null) return [role, undefined];
    return [role, '$value' in token ? token.$value : tokenValues(token)];
  }));
}

export function srgb(value: string) {
  if (value === 'transparent') return { colorSpace: 'srgb', components: [0, 0, 0], alpha: 0 };
  const channels = value.startsWith('#')
    ? value.slice(1).match(/../g)?.map((channel) => Number.parseInt(channel, 16))
    : value.match(/[\d.]+/g)?.map(Number);
  const [red, green, blue, alpha = 1] = channels ?? [];
  return { colorSpace: 'srgb', components: [red, green, blue].map((channel) => Number(channel) / 255), alpha };
}
