import { expect, it } from 'vitest';
import { hrefFor, parseRoute, type Route } from '../../src/app/routes';

const base = '/scout-next/';

it.each<[string, Route, string?]>([
  ['', { kind: 'all' }, '#all'],
  ['#all', { kind: 'all' }],
  ['#following', { kind: 'following' }],
  ['#daily', { kind: 'daily' }],
  ['#lists', { kind: 'lists' }],
  ['#list/Motion%20%26%20Touch', { kind: 'list', name: 'Motion & Touch' }],
  ['#top', { kind: 'top' }],
  ['#interest/Robot%2FHand', { kind: 'interest', name: 'Robot/Hand' }],
  ['#venue/Motion%20Workshop', { kind: 'venue', name: 'Motion Workshop' }],
  ['#venue/Motion%20Workshop/2024', { kind: 'venue', name: 'Motion Workshop', year: 2024 }],
  ['#interests', { kind: 'interests' }],
  ['#people', { kind: 'people' }],
  ['#settings', { kind: 'settings' }],
  ['#search', { kind: 'search', query: '' }],
  ['#search?q=a%20%26%20b+c', { kind: 'search', query: 'a & b+c' }, '#search?q=a%20%26%20b%2Bc'],
  ['#paper/fixture%2Fmotion', { kind: 'paper', id: 'fixture/motion', view: 'overview' }],
  ['#paper/fixture-motion/read', { kind: 'paper', id: 'fixture-motion', view: 'paper' }],
])('parses %s', (hash, route, canonical = hash) => {
  expect(parseRoute(hash, base, base)).toEqual(route);
  expect(hrefFor(route, base, false)).toBe(base + canonical);
});

it.each<[string, string]>([
  ['#email', '#all'],
  ['#latest', '#all'],
  ['#alert/Motion', '#all'],
  ['#venues', '#all'],
  ['#group/Motion', '#all'],
  ['#library', '#lists'],
  ['#interests/groups', '#interests'],
  ['#interests/interests', '#interests'],
  ['#interests/old', '#interests'],
  ['#list/', '#lists'],
  ['#list/%ZZ', '#lists'],
  ['#paper/', '#all'],
  ['#paper//read', '#all'],
  ['#paper/%ZZ', '#all'],
  ['#read/', '#all'],
  ['#read//notes', '#all'],
  ['#search?q=%ZZ', '#search'],
  ['#unknown', '#all'],
])('routes %s to %s', (hash, canonical) => {
  expect(hrefFor(parseRoute(hash, base, base), base, false)).toBe(base + canonical);
});

it.each<[string, string, Route]>([
  ['#paper/fixture-motion/questions', '#paper/fixture-motion', { kind: 'paper', id: 'fixture-motion', view: 'overview' }],
  ['#read/fixture-motion', '#paper/fixture-motion/read', { kind: 'paper', id: 'fixture-motion', view: 'paper' }],
  ['#read/fixture-motion/notes', '#paper/fixture-motion/read', { kind: 'paper', id: 'fixture-motion', view: 'paper', panel: 'notes' }],
  ['#read/fixture-motion/pdf', '#paper/fixture-motion/read', { kind: 'paper', id: 'fixture-motion', view: 'paper', panel: 'pdf' }],
])('preserves the intent of %s at %s', (hash, canonical, route) => {
  expect(parseRoute(hash, base, base)).toEqual(route);
  expect(hrefFor(route, base, false)).toBe(base + canonical);
});

it('opens a cold share path and honors an explicit reader hash', () => {
  const path = '/scout-next/p/fixture-motion/';
  expect(parseRoute('', path, base)).toEqual({ kind: 'paper', id: 'fixture-motion', view: 'overview' });
  expect(parseRoute('#paper/fixture-motion/read', path, base)).toEqual({ kind: 'paper', id: 'fixture-motion', view: 'paper' });
  expect(parseRoute('', '/another-app/p/fixture-motion/', base)).toEqual({ kind: 'all' });
});

it.each([
  ['fixture-motion', true, 'p/fixture-motion/#paper/fixture-motion'],
  ['fixture-motion', false, '#paper/fixture-motion'],
  ['up-012345abcdef', true, '#paper/up-012345abcdef'],
  ['fixture/motion', true, '#paper/fixture%2Fmotion'],
])('emits a permitted href for %s when sharing is %s', (id, sharePages, suffix) => {
  expect(hrefFor({ kind: 'paper', id, view: 'overview' }, base, sharePages)).toBe(base + suffix);
});
