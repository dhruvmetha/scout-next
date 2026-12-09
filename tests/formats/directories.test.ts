import { expect, test } from 'vitest';
import { mergeInterests, mergePeople, readInterests, readPeople } from '../../src/data/formats/directories';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

test('reads a schema 1 interest with its legacy relevance value', () => {
  const text = 'status,interest_name,relevance_mapping\nconfirmed,Folding,legacy\n';
  expect(readInterests(encoder.encode(text))).toEqual({
    header: ['status', 'interest_name', 'relevance_mapping'],
    rows: [{ status: 'confirmed', interest_name: 'Folding', relevance_mapping: 'legacy' }],
  });
});

test('rejects an interest table without its status column', () => {
  expect(() => readInterests(encoder.encode('interest_name\nFolding\n'))).toThrow();
});

test('merges alias deltas across concurrent renames and keeps fields and rows added remotely', () => {
  const before = {
    interest_name: 'Folding', status: 'suggested', aliases: 'Retired|Archive', notes: 'First note',
  };
  const after = { ...before, interest_name: 'Paper models', aliases: 'Archive|Manual name', notes: 'One, "two"\nThree' };
  const remote = 'status,notes,interest_name,aliases,worker\n'
    + 'confirmed,First note,Paper structures,Retired|Archive|Folding|Worker name,new label\n'
    + 'suggested,,Cutting,,new row\n';
  expect(mergeInterests(encoder.encode(remote), [{ before, after }])).toEqual(encoder.encode(
    'status,notes,interest_name,aliases,worker\r\n'
    + 'confirmed,"One, ""two""\nThree",Paper models,Archive|Folding|Worker name|Manual name|Paper structures,new label\r\n'
    + 'suggested,,Cutting,,new row\r\n',
  ));
});

test('folds a stale edit into the remotely renamed row and rewrites its edited reference', () => {
  const before = { interest_name: 'Folding', related_to: '', status: 'confirmed' };
  const after = { ...before, related_to: 'Cutting' };
  const remote = 'interest_name,status,aliases,related_to\n'
    + 'Paper models,confirmed,Folding,\nTemplates,confirmed,Cutting,\n';
  const current = { ...before, interest_name: 'Paper models', aliases: 'Folding' };
  const edits = [{ before, after }, { before: current, after: { ...current, status: 'rejected' } }];
  expect(mergeInterests(encoder.encode(remote), edits)).toEqual(encoder.encode(
    'interest_name,status,aliases,related_to\r\nPaper models,rejected,Folding,Templates\r\nTemplates,confirmed,Cutting,\r\n',
  ));
});

test.each(['Templates', 'cutting'])('rejects a rename that takes the reserved name %s', interest_name => {
  const before = { interest_name: 'Folding', status: 'confirmed' };
  const remote = 'interest_name,status,aliases\nFolding,confirmed,\nTemplates,confirmed,Cutting\n';
  expect(() => mergeInterests(encoder.encode(remote), [{ before, after: { ...before, interest_name } }]))
    .toThrow();
});

test('refuses to rename a saved interest when the remote header cannot store aliases', () => {
  const before = { interest_name: 'Folding', status: 'confirmed' };
  expect(() => mergeInterests(encoder.encode('interest_name,status\nFolding,confirmed\n'), [
    { before, after: { ...before, interest_name: 'Paper models' } },
  ])).toThrow();
});

const peopleHeader = 'person_key,display_name,status,aliases,openalex_ids,discovered_from,date_added,date_updated,notes,episode';
const row = { person_key: 'mira-example', display_name: 'Mira Example' };
const follow = { status: 'confirmed', date_updated: '2001-02-04', episode: '1234567890abcdef' } as const;

test('reads a legacy People row with its worker column and status', () => {
  const text = 'person_key,display_name,status,worker\nmira-example,Mira Example,someday,identified\n';
  expect(readPeople(encoder.encode(text))).toEqual({
    header: ['person_key', 'display_name', 'status', 'worker'],
    rows: [{ ...row, status: 'someday', worker: 'identified' }],
  });
});

test('reads legacy People records separated by bare carriage returns', () => {
  const bytes = encoder.encode('person_key,display_name,status\rmira-example,Mira Example,confirmed\r');
  expect(readPeople(bytes).rows).toEqual([{ ...row, status: 'confirmed' }]);
});

test('preserves a literal quote inside an unquoted People name', () => {
  const bytes = encoder.encode('person_key,display_name,status\nmira-example,Mi"ra Example,confirmed\n');
  expect(readPeople(bytes).rows).toEqual([{ ...row, display_name: 'Mi"ra Example', status: 'confirmed' }]);
});

test('a malformed People file blocks the same edit that can create an absent file', () => {
  const malformed = 'person_key,display_name,status,episode\nmira-example,Mira Example,rejected,broken\n';
  const edit = { row, change: follow };
  expect(() => mergePeople(encoder.encode(malformed), edit)).toThrow();
  expect(mergePeople(null, edit).bytes).toEqual(encoder.encode(
    peopleHeader + '\r\nmira-example,Mira Example,confirmed,,,,,2001-02-04,,1234567890abcdef\r\n',
  ));
});

test('a follow resolves a folded remote alias and writes its episode without replacing worker metadata', () => {
  const text = 'status,display_name,person_key,worker,aliases,openalex_ids\n'
    + 'rejected,Mira Sample,mira-sample,identified,Míra M. Example Jr.,A1234\n';
  expect(mergePeople(encoder.encode(text), { row, change: follow }).bytes).toEqual(encoder.encode(
    'status,display_name,person_key,worker,aliases,openalex_ids,discovered_from,date_added,date_updated,notes,episode\r\n'
    + 'confirmed,Mira Sample,mira-sample,identified,Míra M. Example Jr.,A1234,,,2001-02-04,,1234567890abcdef\r\n',
  ));
});

test('an unfollow preserves the latest episode', () => {
  const text = peopleHeader + '\nmira-example,Mira Example,confirmed,,,,,2001-02-04,,1234567890abcdef\n';
  const merged = mergePeople(encoder.encode(text), { row, change: { status: 'rejected', date_updated: '2001-02-05' } });
  expect(merged.bytes).toEqual(encoder.encode(
    peopleHeader + '\r\nmira-example,Mira Example,rejected,,,,,2001-02-05,,1234567890abcdef\r\n',
  ));
});

test('Undo restores the owned follow fields and keeps a worker edit', () => {
  const text = peopleHeader + '\nmira-example,Mira Example,rejected,,,,,2001-02-03,,fedcba0987654321\n';
  const merged = mergePeople(encoder.encode(text), { row, change: follow });
  if (!merged.undo || !merged.bytes) throw new Error('Expected a follow to undo');
  const remote = encoder.encode(decoder.decode(merged.bytes).replace(',,1234567890abcdef', ',worker note,1234567890abcdef'));
  expect(mergePeople(remote, merged.undo).bytes).toEqual(encoder.encode(
    peopleHeader + '\r\nmira-example,Mira Example,rejected,,,,,2001-02-03,worker note,fedcba0987654321\r\n',
  ));
});

test('Undo leaves a subsequent follow episode in place', () => {
  const text = peopleHeader + '\nmira-example,Mira Example,rejected,,,,,2001-02-03,,fedcba0987654321\n';
  const merged = mergePeople(encoder.encode(text), { row, change: follow });
  if (!merged.undo || !merged.bytes) throw new Error('Expected a follow to undo');
  const remote = encoder.encode(decoder.decode(merged.bytes).replace('1234567890abcdef', '0000000000000000'));
  expect(mergePeople(remote, merged.undo).bytes).toBe(remote);
});

test('Undo removes a created row only while every remote column matches', () => {
  const merged = mergePeople(null, { row, change: follow });
  if (!merged.undo || !merged.bytes) throw new Error('Expected a created row to undo');
  expect(mergePeople(merged.bytes, merged.undo).bytes).toEqual(encoder.encode(peopleHeader + '\r\n'));
  const remote = encoder.encode(decoder.decode(merged.bytes).replace('episode\r\n', 'episode,worker\r\n')
    .replace('1234567890abcdef\r\n', '1234567890abcdef,identified\r\n'));
  expect(mergePeople(remote, merged.undo).bytes).toBe(remote);
});
