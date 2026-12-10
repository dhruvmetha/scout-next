import { isRecord } from '../../src/data/json';
import { validateEnvelope } from '../../src/data/vault';

export async function checkFixtureWrites(
  requests: readonly { path: string; method: string; body: unknown }[],
  paths: readonly (string | RegExp)[], secrets: readonly string[], readBlob: (sha: string) => Promise<string>,
): Promise<void> {
  function checkSecrets(text: string) {
    if (secrets.some(secret => text.includes(secret))) throw new Error('Readable private data in fixture write');
  }

  function checkFile(file: string, content: string | null) {
    if (!paths.some(allowed => typeof allowed === 'string' ? file === allowed : allowed.test(file))) {
      throw new Error('Unexpected write to ' + file);
    }
    if (content === null) return;
    checkSecrets(content);
    if (!file.startsWith('annotations/') || file === 'annotations/_vault.json') return;
    const envelope: unknown = JSON.parse(content);
    validateEnvelope(envelope);
    if (isRecord(envelope) && Object.keys(envelope).length !== 4) throw new Error('Unexpected vault envelope fields');
  }

  for (const { path, method, body } of requests) {
    if (method === 'GET') continue;
    checkSecrets(path);
    checkSecrets(JSON.stringify(body));
    if (!isRecord(body)) continue;
    if (typeof body.content === 'string') {
      const content = new TextDecoder().decode(Uint8Array.from(atob(body.content), char => char.charCodeAt(0)));
      if (method === 'PUT' && path.startsWith('/contents/')) checkFile(path.slice('/contents/'.length), content);
      else checkSecrets(content);
    }
    if (path !== '/git/trees' || !Array.isArray(body.tree)) continue;
    for (const row of body.tree as unknown[]) {
      if (!isRecord(row) || typeof row.path !== 'string') throw new Error('Invalid fixture tree entry');
      if (typeof row.content === 'string') checkFile(row.path, row.content);
      else if (row.sha === null) checkFile(row.path, null);
      else if (typeof row.sha === 'string') checkFile(row.path, await readBlob(row.sha));
      else throw new Error('Missing fixture tree content');
    }
  }
}
