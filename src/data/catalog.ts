import { readGroups, readInterests, readPeople } from './formats/directories';
import { machineLanes, readListDefinitions, readingListsPath } from './formats/lists';
import { readPaperPair } from './formats/papers';
import { readTaste, type TasteFeedback } from './formats/worker-files';
import { type githubReader } from './github';

export type Paper = ReturnType<typeof readPaperPair>['rows'][number];

export type Catalog = {
  head: string;
  papers: Paper[];
  interests: ReturnType<typeof readInterests>['rows'];
  people: ReturnType<typeof readPeople>['rows'];
  lists: ReturnType<typeof readListDefinitions>;
  groups?: ReturnType<typeof readGroups>['rows'];
  taste?: NonNullable<Awaited<ReturnType<typeof readTaste>>>;
};

export async function loadCatalog(
  reader: Pick<ReturnType<typeof githubReader>, 'head' | 'readAt'> & { readonly signal: AbortSignal },
): Promise<Catalog> {
  const head = await reader.head();
  reader.signal.throwIfAborted();
  const [metadata, state, interestsFile, peopleFile, listsFile, tasteFile, groupsFile] = await Promise.all([
    reader.readAt(head, 'papers_database.csv'),
    reader.readAt(head, 'papers_state.csv'),
    reader.readAt(head, 'interests_database.csv'),
    reader.readAt(head, 'people_database.csv'),
    reader.readAt(head, readingListsPath),
    reader.readAt(head, 'taste.json'),
    reader.readAt(head, 'groups_database.csv'),
  ]);
  reader.signal.throwIfAborted();
  if (!metadata || !interestsFile) throw new Error('Required paper or interest metadata is missing');

  const { rows: papers } = readPaperPair(metadata.bytes, state?.bytes ?? null);
  const { rows: interests } = readInterests(interestsFile.bytes);
  const { rows: people } = readPeople(peopleFile?.bytes ?? null);
  const lists = readListDefinitions(listsFile?.text ?? null);
  const catalog = { head, papers, interests, people, lists, ...(groupsFile && { groups: readGroups(groupsFile.bytes).rows }) };
  if (!tasteFile) return catalog;

  const feedback: TasteFeedback[] = [];
  for (const paper of papers) {
    if (paper.id.startsWith('up-')) continue;
    const flag = (value?: string) => value?.trim() === 'true' ? 'true' : '';
    const starred = flag(paper.is_starred);
    const passed = flag(paper.is_passed);
    const hidden = flag(paper.is_hidden);
    const memberships = [...new Set((paper.user_lists ?? '').split('|')
      .filter(name => name && !machineLanes.includes(name)))].sort();
    const reason = paper.hide_reason ?? '';
    if (starred || passed || hidden || memberships.length || reason) {
      feedback.push([paper.id, starred, passed, hidden, memberships, reason, paper.title, paper.abstract ?? '']);
    }
  }
  feedback.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const taste = await readTaste(tasteFile.bytes, {
    now: Date.now(), feedback, papers: papers.map(({ id, title, abstract }) => ({ id, title, abstract: abstract ?? '' })),
  }).catch(() => undefined);
  reader.signal.throwIfAborted();
  return taste ? { ...catalog, taste } : catalog;
}
