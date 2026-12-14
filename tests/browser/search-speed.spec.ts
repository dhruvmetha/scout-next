import { expect, test, type Locator, type Page } from '@playwright/test';
import { runnerImport } from 'vite';
import { hrefFor } from '../../src/app/routes';
import { loadCatalog } from '../../src/data/catalog';
import { fixtureGit } from '../../src/data/fixture-git';
import { githubReader } from '../../src/data/github';
import { scoutServer } from './scout-server';

const pageSize = 30;
const interestB = 'Interest B';
const fixtureTime = new Date('2026-12-10T00:00:00Z');
const paperId = (index: number) => `speed-${String(index).padStart(4, '0')}`;
const cohorts = [
  [200, 'study', 'Mira Reed', 'Interest A'],
  [900, 'wax study', 'Mira Reed', 'Interest A'],
  [900, 'woven study', 'Mira Reed', 'Interest A'],
  [900, 'work study', 'Mira Reed', 'Interest A'],
  [300, 'world study', 'Mira Reed', 'Interest A'],
  [300, 'world study', 'Leo Reed', 'Interest A'],
  [300, 'world study', 'Leo Reed', interestB],
] as const;

let index = 0;
const files = {
  'papers_database.csv': [
    'id,title,authors,publishing_date,matched_interests,arxiv_id,doi,source_ref,machine_strengths,machine_topics,machine_pdf_url',
    ...cohorts.flatMap(([size, title, authors, interest]) => Array.from({ length: size }, () => {
      index += 1;
      return `${paperId(index)},${title} ${String(index)},${authors},2000-01-01,${interest},,,,,,`;
    })),
  ].join('\n') + '\n',
  'papers_state.csv': 'id,is_read,is_starred,user_lists,user_notes,theme_groups,is_hidden,pdf_url,match_strengths,topics_removed,pdf_removed,hide_reason,is_passed\n',
  'interests_database.csv': 'interest_name,status,relevance_mapping\nInterest A,confirmed,definitely\nInterest B,confirmed,definitely\n',
};

const steps = [
  { query: '', first: 1, total: 3800 },
  { query: 'w', first: 201, total: 3600 },
  { query: 'wo', first: 1101, total: 2700 },
  { query: 'wor', first: 2001, total: 1800 },
  { query: 'world', first: 2901, total: 900 },
  { query: 'world author:o', first: 3201, total: 600 },
  { query: 'world author:o', first: 3501, total: 300, unfilteredTotal: 600, interest: interestB },
].map(({ first, ...step }) => ({
  ...step,
  ids: Array.from({ length: pageSize }, (_, offset) => paperId(first + offset)),
}));

test('timing fixture changes every visible result', async () => {
  const { signal } = new AbortController();
  const catalog = await loadCatalog({
    ...githubReader(fixtureGit(files), 'example-owner/fixture-library', 'main', signal), signal,
  });
  const nodeEnv = process.env.NODE_ENV;
  const { module: { searchCatalog } } = await runnerImport<typeof import('../../src/data/search')>(
    './src/data/search.ts', { configFile: false, logLevel: 'error' },
  ).finally(() => {
    if (nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = nodeEnv;
  });
  let previous: string[] = [];
  for (const { query, interest, ids, total, unfilteredTotal = total } of steps) {
    const { ids: matches, total: wordMatches } = searchCatalog(catalog, query, 'all', 'best', {
      interestIds: interest ? [interest] : [], venueIds: [], year: { mode: 'any' },
    });
    const visible = matches.slice(0, pageSize);
    expect(visible, query).not.toEqual(previous);
    expect(visible, query).toEqual(ids);
    expect(matches, query).toHaveLength(total);
    expect(wordMatches, query).toBe(unfilteredTotal);
    previous = visible;
  }
});

test.use({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  hasTouch: true,
  isMobile: true,
  serviceWorkers: 'block',
});

async function expectView(page: Page, step: (typeof steps)[number], action?: { target: Locator; eventType: 'input' | 'click' }) {
  const { ids, total, query } = step;
  const expected = { ids, total, mounted: pageSize };
  const eventType = action?.eventType;
  const observation = await (action?.target ?? page.getByRole('main', { includeHidden: true })).evaluateHandle(
    (element, { expected, eventType, query }) => {
      const readView = () => {
        const main = document.querySelector('main');
        const posts = Array.from(main?.querySelectorAll('article') ?? []);
        const count = Array.from(main?.querySelectorAll('[role="status"]') ?? [], status =>
          /^([\d,]+)(?: of [\d,]+)? (?:papers|results)\b/.exec(status.textContent.trim())?.[1]).find(Boolean);
        return {
          ids: posts.filter(post => post.checkVisibility({ visibilityProperty: true })).map(post =>
            post.querySelector<HTMLAnchorElement>('a[href*="#paper/"]')?.hash.slice('#paper/'.length) ?? null),
          total: count ? Number(count.replaceAll(',', '')) : null,
          mounted: posts.length,
        };
      };
      let start = eventType ? undefined : performance.now();
      const listener = new AbortController();
      const committed = new Promise<{ view: ReturnType<typeof readView>; elapsed: number | null }>(resolve => {
        const observer = new MutationObserver(check);
        const timeout = window.setTimeout(() => { finish(readView(), null); }, 5000);
        function finish(view: ReturnType<typeof readView>, elapsed: number | null) {
          observer.disconnect();
          listener.abort();
          window.clearTimeout(timeout);
          resolve({ view, elapsed });
        }
        function check() {
          const view = readView();
          if (view.total === expected.total && view.mounted === expected.mounted && view.ids.length === expected.ids.length
            && view.ids.every((id, index) => id === expected.ids[index])) {
            finish(view, start === undefined ? null : performance.now() - start);
          }
        }
        observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
        if (eventType) {
          element.addEventListener(eventType, event => {
            if (event.isTrusted && event.target === element
              && (eventType === 'click' || (element instanceof HTMLInputElement && element.value === query))) {
              start ??= event.timeStamp;
            }
          }, { capture: true, signal: listener.signal });
        }
        check();
      });
      return { committed };
    }, { expected, eventType, query },
  );
  try {
    if (action?.eventType === 'input') await action.target.fill(query);
    if (action?.eventType === 'click') await action.target.click();
    const { view, elapsed } = await observation.evaluate(result => result.committed);
    expect(view).toEqual(expected);
    if (elapsed === null) throw new Error('The expected page did not commit after the action');
    return elapsed;
  } finally {
    await observation.dispose();
  }
}

for (const timed of [false, true]) {
  test(timed ? 'search speed gate' : 'search commits every expected first page', async ({ browserName, context, page }) => {
    test.skip(timed && browserName !== 'chromium', 'CPU throttling uses Chromium CDP');
    test.fixme(true, 'Search renders in Task 13b, which removes this mark');
    const server = await scoutServer(context, files);
    try {
      await page.clock.setFixedTime(fixtureTime);
      if (timed) {
        const cdp = await context.newCDPSession(page);
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      }
      const path = hrefFor({ kind: 'search', query: '' }, '/scout-next/', false);
      expect((await page.goto(server.origin + path))?.status()).toBe(200);
      const search = page.getByRole('textbox', { name: 'Search papers' }).or(page.getByRole('searchbox', { name: 'Search papers' }));
      let previous: (typeof steps)[number] | undefined;
      for (const step of steps) {
        const label = step.interest ? `Apply ${step.interest}` : step.query || 'Empty search';
        await test.step(label, async () => {
          let action: Parameters<typeof expectView>[2];
          if (step.interest) {
            await page.getByRole('button', { name: 'Filters', exact: true }).click();
            await page.getByRole('checkbox', { name: /^Interest B\b/ }).check();
            if (previous) await expectView(page, previous);
            action = { target: page.getByRole('button', { name: `Show ${String(step.total)} papers` }), eventType: 'click' };
          } else if (step.query) {
            action = { target: search, eventType: 'input' };
          }
          const elapsed = await expectView(page, step, action);
          if (timed && action) {
            const budget = action.eventType === 'click' ? 100 : 150;
            console.log(`${label}: ${elapsed.toFixed(1)} ms (limit ${String(budget)} ms)`);
            expect.soft(elapsed, label).toBeLessThan(budget);
          }
        });
        previous = step;
      }
    } finally {
      await server.close();
    }
  });
}
