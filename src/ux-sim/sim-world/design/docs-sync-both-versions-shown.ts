import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldFailure } from '../types.js';

const copy = 'plan (다른 컴퓨터 2026-12-23).md';

async function setup(root: string) {
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'plan.md'), 'first\r\n');
  await writeFile(join(root, copy), 'second\n');
  const where = { resolveRepository: () => ({ repoRoot: root, repoSource: 'project' as const }) };
  const choose = async (choice: string) => {
    const first = await (await handleDesignDocs(new Request('http://localhost/v1/design/docs?path=plan.md'), where)).json() as { version: string };
    const second = await (await handleDesignDocs(new Request(`http://localhost/v1/design/docs?path=${encodeURIComponent(copy)}`), where)).json() as { version: string };
    return handleDesignDocs(new Request('http://localhost/v1/design/docs?path=plan.md&action=pair-choose', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ other: copy, choice, originalVersion: first.version, otherVersion: second.version }),
    }), where);
  };
  return { choose, where };
}

async function content(path: string): Promise<string> {
  return readFile(path, 'utf8').catch(() => '<missing>');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-SYNC-BOTH-VERSIONS-SHOWN',
  title: 'Resolve both kept document versions',
  run: async (ctx) => {
    const first = join(ctx.universeRoot, 'choose-first');
    const keep = join(ctx.universeRoot, 'keep-both');
    const second = join(ctx.universeRoot, 'choose-other');
    const selected = await setup(first);
    const both = await setup(keep);
    const other = await setup(second);
    const beforeResponse = await handleDesignDocs(new Request('http://localhost/v1/design/docs'), selected.where);
    const before = await beforeResponse.json() as { files?: Array<{ path: string; syncPair?: string }> };
    const selectedResponse = await selected.choose('this');
    const active = await content(join(first, 'plan.md'));
    const archivedNames = await readdir(join(first, 'put-away')).catch(() => [] as string[]);
    const archived = await Promise.all(archivedNames.map(name => content(join(first, 'put-away', name, copy))));
    const otherResponse = await other.choose('other');
    const otherActive = await content(join(second, 'plan.md'));
    const otherFolders = await readdir(join(second, 'put-away')).catch(() => [] as string[]);
    const otherArchived = await Promise.all(otherFolders.map(name => content(join(second, 'put-away', name, 'plan.md'))));
    const bothResponse = await both.choose('both');
    const listed = await handleDesignDocs(new Request('http://localhost/v1/design/docs'), both.where);
    const listing = await listed.json() as { files?: Array<{ path: string; syncPair?: string }> };
    const left = await content(join(keep, 'plan.md'));
    const right = await content(join(keep, copy));
    const marked = listing.files?.filter(file => (file.path === 'plan.md' || file.path === copy) && file.syncPair) ?? [];
    const failures: string[] = [];
    if (!beforeResponse.ok || before.files?.find(file => file.path === 'plan.md')?.syncPair !== copy || before.files?.find(file => file.path === copy)?.syncPair !== 'plan.md') failures.push(`U1 expected both files marked as a pair; saw status=${beforeResponse.status} files=${JSON.stringify(before.files)}`);
    if (!selectedResponse.ok || active !== 'first\r\n' || !archived.includes('second\n')) failures.push(`C1 expected chosen bytes and put-away bytes; saw status=${selectedResponse.status} active=${JSON.stringify(active)} archived=${JSON.stringify(archived)}`);
    if (!otherResponse.ok || otherActive !== 'second\n' || !otherArchived.includes('first\r\n')) failures.push(`Other expected chosen bytes and put-away bytes; saw status=${otherResponse.status} active=${JSON.stringify(otherActive)} archived=${JSON.stringify(otherArchived)}`);
    if (!bothResponse.ok || !listed.ok || !listing.files?.some(file => file.path === 'plan.md') || !listing.files?.some(file => file.path === copy) || left !== 'first\r\n' || right !== 'second\n' || marked.length !== 0) failures.push(`E1 expected both bytes and no marks; saw status=${bothResponse.status} left=${JSON.stringify(left)} right=${JSON.stringify(right)} marks=${marked.length}`);
    return failures.length ? simWorldFailure(failures.join('; ')) : { ok: true };
  },
}];
