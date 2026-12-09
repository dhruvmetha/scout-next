import type { githubReader } from '../github';
import { isRecord } from '../json';
import { isCount, isLibraryId, isSha256, isStamp, readObject, sha256 } from './worker-files';

const indexPath = 'briefs/_index.json';
const indexCap = 2 * 1024 * 1024;
const currentRecipe = 'brief-v3';
const currentQuestions = [
  ['problem', 'What problem does this paper solve? (The answer to this question should not include the solution—just the problem. Why should I care about this paper?)'],
  ['audience', 'Who is the target audience? What sub-community will be interested in this work?'],
  ['contributions', 'What are the core technical and conceptual contributions?'],
  ['justification', 'What are the technical justifications for taking this approach?'],
  ['benefits', "What can we now do that wasn't possible before? What are the benefits of this method?"],
  ['prior', "What are some previous methods and why couldn't they do the same things?"],
  ['experiments', 'For each contribution / benefit of the method(s), describe the experiment(s) that will showcase this benefit clearly.'],
  ['reuse', 'Why would somebody else use this work or build on it?'],
  ['limitations', 'What are the limitations of the work, and for each limitation, how will it be addressed?'],
  ['takeaway', 'What is the single most important point that you want a reader to take away from this'],
];
const outcomes = [
  'answered', 'no_open_text', 'host_not_allowed', 'pdf_missing', 'not_a_pdf', 'too_large',
  'no_text_layer', 'no_usable_text', 'gave_up_fetch', 'rejected',
];

function briefPath(paper: string) {
  if (!isLibraryId(paper)) throw new Error('Invalid brief paper id');
  return `briefs/${paper}.json`;
}

function isRecipe(value: unknown): value is string {
  return typeof value === 'string' && /^brief-v\d{1,4}$/.test(value);
}

function isBriefText(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.isWellFormed()
    && !/(?![\t\r\n])\p{Cc}/u.test(value);
}

function malformedBrief(field: string) {
  return Object.assign(new Error('The brief file is malformed: ' + field), { briefWhy: 'invalid' });
}

function readBriefSource(source: unknown, upload: boolean) {
  if (source === null || typeof source !== 'object' || (!upload && Array.isArray(source))
    || !('url' in source) || typeof source.url !== 'string' || !source.url
    || !('sha256' in source) || !isSha256(source.sha256)
    || !('bytes' in source) || !isCount(source.bytes)
    || !('pages_total' in source) || !isCount(source.pages_total)
    || !('pages_supplied' in source) || !isCount(source.pages_supplied)
    || !('chars' in source) || !isCount(source.chars)
    || !('truncated' in source) || typeof source.truncated !== 'boolean') {
    throw upload ? malformedBrief('source') : new Error('Invalid brief source');
  }
  if (!source.pages_supplied || source.pages_total < source.pages_supplied
    || source.truncated !== (source.pages_supplied < source.pages_total) || !source.chars || !source.bytes) {
    throw upload ? malformedBrief('coverage') : new Error('Invalid brief source');
  }
  return source;
}

export function briefFileOK(value: unknown, paper: string) {
  if (!isRecord(value) || value.schema !== 1) throw malformedBrief('schema');
  if (value.paper !== paper || !/^up-[0-9a-f]{12}$/.test(paper)) throw malformedBrief('paper');
  if (!isRecipe(value.recipe)) throw malformedBrief('recipe');
  for (const field of ['model', 'effort', 'instructions_sha256', 'answered_at', 'title']) {
    if (typeof value[field] !== 'string') throw malformedBrief(field);
  }
  if (!isStamp(value.answered_at)) throw malformedBrief('answered_at');
  readBriefSource(value.source, true);
  if (!Array.isArray(value.answers) || value.answers.length !== 10) throw malformedBrief('answers');
  value.answers.forEach((entry: unknown, index) => {
    const n = index + 1;
    if (entry === null || typeof entry !== 'object' || !('n' in entry) || entry.n !== n
      || !('answer' in entry) || typeof entry.answer !== 'string' || !entry.answer.trim()
      || !('label' in entry) || typeof entry.label !== 'string' || !entry.label.trim()
      || !('key' in entry) || typeof entry.key !== 'string') throw malformedBrief('answer ' + String(n));
    const current = currentQuestions[index];
    if (value.recipe === currentRecipe && (entry.key !== current?.[0] || entry.label !== current[1])) {
      throw malformedBrief('label ' + String(n));
    }
    if (!isBriefText(entry.answer) || !isBriefText(entry.label)) throw malformedBrief('control characters in ' + String(n));
  });
  return value;
}

function readQuestions(value: unknown, recipe: string) {
  if (!Array.isArray(value) || value.length !== 10) throw new Error('Invalid brief questions');
  const entries: unknown[] = value;
  if (!entries.every((entry, index): entry is Record<string, unknown> & { n: number; key: string; label: string } => {
    const current = currentQuestions[index];
    return isRecord(entry) && entry.n === index + 1 && typeof entry.key === 'string' && isBriefText(entry.label)
      && (recipe !== currentRecipe || (entry.key === current?.[0] && entry.label === current[1]));
  })) throw new Error('Invalid brief question');
  return entries;
}

export function readBriefIndex(bytes: Uint8Array) {
  const doc = readObject(bytes, indexCap);
  const { schema, recipe, built_at, papers } = doc;
  if (schema !== 1 || !isRecipe(recipe) || !isStamp(built_at) || !isRecord(papers)) throw new Error('Invalid brief index');
  const questions = readQuestions(doc.questions, recipe);
  if (recipe === currentRecipe && questions.some(q => Object.keys(q).length !== 3)) {
    throw new Error('Invalid current brief question');
  }
  if (new Set(questions.map(q => q.key)).size !== questions.length) throw new Error('Duplicate brief question');
  const entries = Object.entries(papers).map(([id, entry]) => {
    if (!isLibraryId(id) || !isRecord(entry) || typeof entry.outcome !== 'string'
      || !outcomes.includes(entry.outcome) || !isStamp(entry.at)) throw new Error('Invalid brief index entry');
    const { outcome, file } = entry;
    if (file === null && outcome !== 'answered') return [id, { ...entry, outcome, file }] as const;
    if (!isRecord(file) || !isRecipe(file.recipe) || !isSha256(file.sha256) || !isCount(file.bytes) || !file.bytes
      || !isStamp(file.at) || typeof file.model !== 'string' || typeof file.effort !== 'string'
      || typeof file.source_url !== 'string' || !isSha256(file.source_sha256)
      || typeof file.truncated !== 'boolean' || typeof file.current !== 'boolean'
      || !isCount(file.pages_supplied) || !isCount(file.pages_total)) throw new Error('Invalid brief file reference');
    return [id, { ...entry, outcome, file: { ...file, sha256: file.sha256, bytes: file.bytes, current: file.current } }] as const;
  });
  const verifiedPapers = Object.fromEntries<(typeof entries)[number][1]>(entries);
  return { ...doc, schema, recipe, questions, built_at, papers: verifiedPapers };
}

export function readBriefAnswer(path: string, bytes: Uint8Array) {
  const doc = readObject(bytes, Infinity);
  const { paper, recipe, model, effort, instructions_sha256, answered_at, title } = doc;
  if (doc.schema !== 1 || !isLibraryId(paper) || path !== briefPath(paper) || !isRecipe(recipe)
    || typeof model !== 'string' || typeof effort !== 'string' || typeof instructions_sha256 !== 'string'
    || !isStamp(answered_at) || typeof title !== 'string') throw new Error('Invalid brief answer');
  const source = readBriefSource(doc.source, false);
  const answers = readQuestions(doc.answers, recipe).map(question => {
    if (!isBriefText(question.answer)) throw new Error('Invalid brief answer text');
    return { ...question, answer: question.answer };
  });
  return { ...doc, paper, recipe, model, effort, answered_at, title, answers, source: {
    ...source, url: source.url, sha256: source.sha256, pages_total: source.pages_total,
    pages_supplied: source.pages_supplied, truncated: source.truncated,
  } };
}

export function briefAnswerText(answer: string) {
  return answer.replace(/[ \t]*\[\[\s*p\.\s*\d+\s+[\s\S]*?\]\](?:[ \t]+(?=[.,;:!?]))?/g, '').trim();
}

async function matchesBrief(bytes: Uint8Array<ArrayBuffer>, file: { bytes: number; sha256: string }) {
  return bytes.length === file.bytes && await sha256(bytes) === file.sha256;
}

function answered(path: string, bytes: Uint8Array, recipe: string, current = true) {
  const data = readBriefAnswer(path, bytes);
  const old = data.recipe !== recipe ? 'recipe' : current ? null : 'source';
  return { state: 'answered' as const, data, old };
}

export async function readBrief(paper: string, reader: Pick<ReturnType<typeof githubReader>, 'head' | 'readAt'>) {
  const path = briefPath(paper);
  for (let attempt = 0; attempt < 2; attempt++) {
    const head = await reader.head();
    const file = await reader.readAt(head, indexPath);
    if (!file) {
      if (attempt) break;
      const bytes = (await reader.readAt(head, path))?.bytes;
      return bytes ? answered(path, bytes, currentRecipe) : { state: 'none' as const };
    }
    const index = readBriefIndex(file.bytes);
    const entry = Object.hasOwn(index.papers, paper) ? index.papers[paper] : undefined;
    if (!entry) return { state: 'none' as const };
    if (!entry.file) return { state: 'outcome' as const, outcome: entry.outcome };
    const bytes = (await reader.readAt(head, path))?.bytes;
    if (bytes && await matchesBrief(bytes, entry.file)) return answered(path, bytes, index.recipe, entry.file.current);
  }
  throw new Error('Brief answer and index mismatch');
}

export async function mergeBriefAnswer(
  paper: string,
  indexBytes: Uint8Array | null,
  existing: Uint8Array<ArrayBuffer> | null,
  bytes: Uint8Array<ArrayBuffer>,
) {
  const path = briefPath(paper);
  const index = indexBytes ? readBriefIndex(indexBytes) : null;
  const entry = index && Object.hasOwn(index.papers, paper) ? index.papers[paper] : undefined;
  if (entry?.file && index) {
    if (!existing || !await matchesBrief(existing, entry.file)) throw new Error('Brief answer and index mismatch');
    return answered(path, existing, index.recipe, entry.file.current);
  }
  const data = readBriefAnswer(path, bytes);
  const { recipe, answered_at: at, model, effort, source } = data;
  const file = {
    recipe, sha256: await sha256(bytes), bytes: bytes.length, at, model, effort,
    source_url: source.url, source_sha256: source.sha256, truncated: source.truncated,
    pages_supplied: source.pages_supplied, pages_total: source.pages_total, current: true,
  };
  const questions = data.answers.map(({ n, key, label }) => ({ n, key, label }));
  if (new Set(questions.map(q => q.key)).size !== questions.length) throw new Error('Duplicate brief question');
  const updated = new TextEncoder().encode(JSON.stringify({
    ...index, schema: 1, recipe, questions, built_at: at,
    papers: { ...index?.papers, [paper]: { outcome: 'answered', at, file } },
  }));
  if (updated.length > indexCap) throw new Error('Brief index exceeds its size limit');
  return { state: 'write' as const, files: [{ path, bytes }, { path: indexPath, bytes: updated }] as const };
}
