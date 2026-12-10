import { expect, test } from '@playwright/test';
import { scoutServer } from './scout-server';

declare const readSet: Set<string>;
declare function privateHeadCommit(): Promise<string>;

test.use({ serviceWorkers: 'block' });

for (const sharedHistory of [false, true]) {
  test(`fixture seed relay is ${sharedHistory ? 'enabled by request' : 'off by default'}`, async ({ context }) => {
    const server = await scoutServer(context, {}, sharedHistory ? { sharedHistory } : undefined);
    try {
      const seed = await context.request.get(server.origin + '/scout-next/fixtures/library.json');
      expect(seed.ok()).toBe(true);
      expect(seed.headers()['x-scout-fixture-git']).toBe(sharedHistory ? '1' : undefined);
      expect(await seed.text()).toContain('garden-signals');
    } finally {
      await server.close();
    }
  });
}

test('one fixture history refreshes Next and publishes a read state Classic recognizes', async ({ context, page }) => {
  test.fixme(true, 'The shared catalogue and paper controls render in Task 13b, which removes this mark');
  const server = await scoutServer(context, {}, { sharedHistory: true });
  try {
    const classic = await context.newPage();
    await classic.addInitScript(() => {
      localStorage.setItem('scholar_target_v1', 'synthetic/private-papers@main');
      localStorage.setItem('gh_pat', 'synthetic-test-token');
    });
    await classic.goto(server.origin + '/scholar-dashboard/');
    await page.goto(server.origin + '/scout-next/');
    await expect(page.getByText('Folding paper moons', { exact: true })).toBeVisible();

    const papers = (await server.files(await server.head()))['papers_database.csv'];
    if (!papers) throw new Error('Missing fixture papers');
    await server.advance({
      'papers_database.csv': papers + 'example-paper-gold,Folding paper suns,Mira Example,probably,,,,,,\n',
    });
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(page.getByText('Folding paper suns', { exact: true })).toBeVisible();
    await page.goto(server.origin + '/scout-next/#paper/example-paper-amber');
    await page.getByRole('button', { name: 'Mark read' }).click();
    await expect.poll(async () => (await server.files(await server.head()))['papers_state.csv'])
      .toContain('example-paper-amber,true');

    const tip = await server.head();
    expect(server.requests.findLast(request => request.method === 'PATCH')?.client).toBe(page);
    await classic.reload();
    await expect.poll(() => classic.evaluate(() => readSet.has('example-paper-amber'))).toBe(true);
    expect(await classic.evaluate(() => privateHeadCommit())).toBe(tip);
  } finally {
    await server.close();
  }
});
