import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-NEW-DOCUMENT', title: 'New documents in an empty project',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'project'); mkdirSync(folder, { recursive: true });
    const route = (path: string, init?: RequestInit) => handleDesignDocs(new Request(`http://pc/v1/design/docs${path}`, init), { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }) });
    const make = async (kind: string, name: string) => (await route('?action=new', { method: 'POST', body: JSON.stringify({ kind, name, language: 'ko' }) })).json() as Promise<{ ok: boolean; path?: string }>;
    const sequence = await make('sequence', 'sequence');
    check('sequence path', sequence.path, 'docs/sequence.mmd');
    const read = await (await route('?path=docs%2Fsequence.mmd')).json() as { kind: string; text: string };
    check('sequence viewer kind', read.kind, 'mermaid');
    check('sequence start', read.text.startsWith('sequenceDiagram\n'), true);
    const requirements = await make('requirements', 'requirements');
    check('requirements path', requirements.path, 'docs/requirements.md');
    const text = readFileSync(join(folder, 'docs/requirements.md'), 'utf8');
    check('example and headings', text.includes('REQ-1') && text.includes('## 목적') && text.includes('## 요구사항'), true);
    const duplicate = await make('sequence', 'sequence');
    check('collision gets numbered', duplicate.path, 'docs/sequence 2.mmd');
    check('original unchanged', readFileSync(join(folder, 'docs/sequence.mmd'), 'utf8'), read.text);
    check('slash refused', (await make('sequence', '../outside')).ok, false);
    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}];
