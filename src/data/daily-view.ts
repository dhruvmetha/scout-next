import type { Catalog, Paper } from './catalog';
import { mergeDailyLedgers, readDailyCurrent, readDailyLedger, type DailyLedger } from './formats/daily';
import { paperIsSaved } from './formats/lists';
import type { FileCache, githubReader } from './github';
import { strengthView } from './ranking';

const currentPath = 'daily/current.json';
const ledgerPath = 'daily_handled.json';
type Current = Awaited<ReturnType<typeof readDailyCurrent>>;
type Card = Current['sections'][number]['cards'][number] & { position: number };
type Reader = Pick<ReturnType<typeof githubReader>, 'readAt'> & {
  readonly signal: AbortSignal;
  readonly getLocalLedger?: () => DailyLedger;
  readonly cache?: FileCache;
};

function presentPapers(catalog: Catalog) {
  return new Map(catalog.papers.filter(paper => !paper._goneRemote).map(paper => [paper.id, paper]));
}

export async function readDailyAt(reader: Reader, catalog: Catalog) {
  const { head } = catalog;
  const { signal, cache } = reader;
  signal.throwIfAborted();
  try {
    const [manifest, owner] = await Promise.all([
      reader.readAt(head, currentPath),
      reader.readAt(head, ledgerPath, cache ? { cache } : undefined),
    ]);
    signal.throwIfAborted();
    const remote = readDailyLedger(owner ? owner.text ?? '' : null);
    let current = manifest ? await readDailyCurrent(manifest.text ?? '') : null;
    signal.throwIfAborted();
    if (current) {
      const papers = presentPapers(catalog);
      if (current.sections.some(section => section.cards.some(card => !papers.has(card.paper)))) current = null;
    }
    // Decisions and Undo can land while the worker manifest is being checked.
    const local = reader.getLocalLedger?.();
    return { current, ledger: local ? mergeDailyLedgers(remote, local) : remote };
  } catch (error) {
    signal.throwIfAborted();
    return { current: null, ledger: reader.getLocalLedger?.() ?? readDailyLedger(null), error };
  }
}

function handledWord(paper: Paper, lists: Catalog['lists']) {
  if (paper.is_hidden === 'true') return 'Hidden';
  if (paperIsSaved(paper, lists)) return 'Saved';
  if (paper.is_passed === 'true') return 'Passed';
  return paper.is_read === 'true' ? 'Read' : '';
}

export function dailyRows(catalog: Catalog, current: Current | null, ledger: DailyLedger, interest: string | null) {
  const available: (Card & { day: string; interest: string })[] = [];
  const rows: (Card & { word: ReturnType<typeof handledWord> })[] = [];
  if (!current) return { sections: [], interest: null, available, rows, count: 0 };

  const confirmed = catalog.interests.filter(row => row.status === 'confirmed');
  const sections = current.sections.filter(section => confirmed.some(row =>
    row.interest_name === section.interest && row.relevance_mapping === section.level))
    .sort((a, b) => Number(b.level === 'definitely') - Number(a.level === 'definitely'));
  const papers = presentPapers(catalog);
  const blocked = new Set(current.blocked);
  const cards = sections.flatMap(section => section.cards.flatMap((card, position) => {
    const paper = papers.get(card.paper);
    if (!paper) return [];
    const word = handledWord(paper, catalog.lists);
    const { strengths } = strengthView(paper, catalog);
    const strongest = confirmed.some(row => strengths.get(row.interest_name ?? '') === 'about') ? 'about' : 'partly';
    const matches = strengths.get(section.interest) === strongest;
    const live = !word && matches && !blocked.has(card.pool);
    if (live) available.push({ ...card, position, day: current.day, interest: section.interest });
    return [{ card: { ...card, position }, section, word, matches, live } as const];
  }));
  const section = sections.find(section => section.interest === interest)
    ?? sections.find(section => section.interest === available[0]?.interest)
    ?? sections[0];
  const undone = new Set(ledger.undone);
  const today = Object.entries(ledger.operations).filter(([id, decision]) =>
    !undone.has(id) && decision.card.day === current.day && decision.card.interest === section?.interest)
    .map(([, decision]) => decision);
  const decidedHere = new Set(today.map(decision => decision.paper));
  const usedPapers = new Set<string>();
  const usedPools = new Set(section?.cards.map(card => card.pool));
  today.sort((a, b) => a.card.position - b.card.position || a.at.localeCompare(b.at));
  for (const { paper, pool, card: { slot, position } } of today) {
    const row = papers.get(paper);
    if (!row || usedPapers.has(paper) || usedPools.has(pool)) continue;
    const word = handledWord(row, catalog.lists);
    if (!word) continue;
    usedPapers.add(paper);
    usedPools.add(pool);
    rows.push({ paper, pool, slot, position, word });
  }

  for (const { card, section: candidate, word, matches, live } of cards) {
    if (candidate === section && !usedPapers.has(card.paper) && (live || (word && (matches || decidedHere.has(card.paper))))) {
      rows.push({ ...card, word });
    }
  }

  return { sections, interest: section?.interest ?? null, available, rows, count: rows.length };
}
