import { expect, test } from '@playwright/test';
import { build } from 'vite';
import type { NotesIndex } from '../../src/data/formats/notes';
import { scoutServer } from './scout-server';

declare const ScoutReading: typeof import('../../src/data/reading');
declare const Vault: { index: Pick<NotesIndex, 'reading'> };
declare const _uploads: Record<string, { title: string }>;
declare const _dataLoaded: boolean;
declare function isOwner(): boolean;
declare function continueReadingList(dbOnly: boolean, everything: boolean): { p: { id: string }; e: unknown }[];
declare function renderContinueReading(): void;
declare function crPhoneHTML(): string;

test.use({ serviceWorkers: 'block' });

const clock = '2001-03-31T00:00:00.000Z';
const cutoff = '2001-03-01T00:00:00.000Z';
const old = '2001-02-28T23:59:59.999Z';
const row = { pos: 2, pages: 6, at: clock, dev: 'Mac' };
const upload = 'up-0123456789ab';
const papers = [
  { id: 'tie-z' }, { id: 'tie-a' }, { id: 'boundary' }, { id: 'remote' }, { id: 'older' },
  { id: 'first-page' }, { id: 'dismissed' }, { id: 'read', is_read: 'true' }, { id: 'hidden', is_hidden: 'true' },
  { id: upload, uploaded: true },
];
const local = {
  'tie-z': row, 'tie-a': row, boundary: { ...row, at: cutoff }, older: { ...row, at: old },
  'first-page': { ...row, pos: 1.999 }, dismissed: { ...row, done: true },
  read: row, hidden: row, missing: row, remote: { ...row, pos: 1, at: old }, [upload]: row,
};
const indexReading = {
  'tie-z': { ...row, pos: 4, dev: 'iPad' },
  remote: { ...row, pos: 3.5, dev: 'iPad' },
};
const projections = [
  { dbOnly: false, everything: false, ids: ['tie-z', 'tie-a', 'remote', upload, 'boundary'] },
  { dbOnly: true, everything: false, ids: ['tie-z', 'tie-a', 'remote', 'boundary'] },
  { dbOnly: false, everything: true, ids: ['tie-z', 'tie-a', 'remote', upload, 'boundary', 'older'] },
  { dbOnly: true, everything: true, ids: ['tie-z', 'tie-a', 'remote', 'boundary', 'older'] },
];

test('complete Continue reading projections match Classic r49', async ({ page, context }) => {
  const server = await scoutServer(context, {
    'papers_database.csv': 'id,title,authors,relevance_tier,arxiv_id,doi,source_ref,machine_strengths,machine_topics,machine_pdf_url\n'
      + papers.filter(p => !p.uploaded).map(p => `${p.id},Fixture ${p.id},Mira Example,probably,,,,,,\n`).join(''),
    'papers_state.csv': 'id,is_read,is_starred,user_lists,user_notes,theme_groups,is_hidden,pdf_url,match_strengths,topics_removed,pdf_removed,hide_reason,is_passed\n'
      + 'read,true,,,,,,,,,,,\nhidden,,,,,,true,,,,,,\n',
  });
  try {
    await page.clock.setFixedTime(new Date(clock));
    await page.addInitScript(({ origin, local }) => {
      if (location.origin !== origin || location.pathname !== '/scholar-dashboard/') return;
      localStorage.setItem('scholar_target_v1', 'synthetic/private-papers@main');
      localStorage.setItem('gh_pat', 'synthetic-test-token');
      localStorage.setItem('scholar_reading_v1', JSON.stringify(local));
    }, { origin: server.origin, local });
    await page.goto(server.origin + '/scholar-dashboard/');
    await expect.poll(() => page.evaluate(() => _dataLoaded && isOwner())).toBe(true);

    const classic = await page.evaluate(({ projections, indexReading, upload }) => {
      Vault.index = { reading: indexReading };
      _uploads[upload] = { title: 'Fixture upload' };
      const orders = projections.map(({ dbOnly, everything }) =>
        continueReadingList(dbOnly, everything).map(({ p, e }) => ({ paperId: p.id, entry: e })));
      renderContinueReading();
      return {
        orders,
        cards: Array.from(document.querySelectorAll<HTMLElement>('#crStrip .cr-card'), card => card.dataset.key),
        phone: new DOMParser().parseFromString(crPhoneHTML(), 'text/html').getElementById('crPhone')?.dataset.key,
      };
    }, { projections, indexReading, upload });
    expect(classic.orders.map(order => order.map(item => item.paperId))).toEqual(projections.map(p => p.ids));
    expect(classic.cards).toEqual(['tie-z', 'tie-a', 'remote']);
    expect(classic.phone).toBe('tie-z');

    const bundle = await build({
      configFile: false, logLevel: 'error',
      define: { 'import.meta.env.SCOUT_BUILD_IDENTITY': JSON.stringify('preview') },
      build: { write: false, lib: { entry: 'src/data/reading.ts', formats: ['es'] } },
    });
    const output = Array.isArray(bundle) ? bundle[0] : bundle;
    const chunk = output && 'output' in output ? output.output[0] : undefined;
    if (chunk?.type !== 'chunk') throw new Error('Missing reading module');
    const moduleUrl = server.origin + '/__test__/reading.js';
    await page.route(moduleUrl, route => route.fulfill({ contentType: 'text/javascript', body: chunk.code }));
    await page.goto(server.origin + '/__test__/');
    await page.addScriptTag({
      type: 'module', content: `import * as reading from ${JSON.stringify(moduleUrl)}; globalThis.ScoutReading = reading;`,
    });
    await page.waitForFunction(() => typeof ScoutReading !== 'undefined');
    const next = await page.evaluate(({ papers, local, indexReading, projections, clock }) =>
      projections.map(({ dbOnly, everything }) =>
        ScoutReading.readingOrder(papers, local, indexReading, { dbOnly, everything, now: Date.parse(clock) })),
    { papers, local, indexReading, projections, clock });
    expect(next).toEqual(classic.orders);
  } finally {
    await server.close();
  }
});
