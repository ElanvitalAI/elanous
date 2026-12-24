import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { currentHashes, readUndoStore, rowTextHash, writeUndoStore } from './store.js';
import { measureOnHost, measureProposals } from './measure.js';
import { remeasureStale } from './remeasure.js';
import type { Measurement } from './assessment.js';
import type { CellIn, PrFacts } from '../../judge-butler/done-when.js';

test('stale rows are measured once and conflicts and absent servers are pinned', async () => {
  const root = mkdtempSync(join(tmpdir(), 'remeasure-test-')), repo = join(root, 'repo'), stateRoot = join(root, 'state');
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { encoding: 'utf8' }).trim();
  const put = (path: string, value: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), value); };
  try {
    mkdirSync(repo); git('init', '-q');
    put('src/ux-sim/worlds/packs/judge/a.yaml', 'scenarios:\n  - id: A\n    module: src/ux-sim/a.ts\n');
    put('src/ux-sim/a.ts', 'export const scene = true;\n');
    for (const id of ['A', 'B', 'C']) put(`src/${id}.ts`, `export const ${id} = true;\n`);
    git('add', '.'); git('commit', '-qm', 'landing (#101)'); const old = git('rev-parse', 'HEAD');
    const patch = (id: string) => { put(`src/${id}.ts`, `export const ${id} = false;\n`); const out = git('diff', '--full-index', '--', `src/${id}.ts`); put(`src/${id}.ts`, `export const ${id} = true;\n`); return out + '\n'; };
    const patches = Object.fromEntries(['A', 'B', 'C'].map(id => [id, patch(id)]));
    const rows = ['A', 'B', 'C'].map(id => ({ cell: id, row: 'C1', textHash: rowTextHash(`${id} promise`), scene: 'judge/A', parts: [{ text: `${id} promise` }], at: new Date().toISOString() }));
    const records: Measurement[] = rows.map(row => ({ cell: row.cell, row: row.row, part: row.parts[0]!.text, rowHash: row.textHash, scene: row.scene, ...currentHashes(repo, old, row.scene, [`src/${row.cell}.ts`]), commit: old, patch: patches[row.cell]!, firstRedLine: `${row.cell} promise broke`, greenSeeds: [1, 2, 3, 4, 5], without: 'red', server: 'previous', time: row.at }));
    writeUndoStore(stateRoot, rows, records);
    put('src/ux-sim/a.ts', 'export const scene = false;\n'); put('src/C.ts', 'export const C = 5;\n'); git('add', '.'); git('commit', '-qm', 'change'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const main = git('rev-parse', 'HEAD'), proof = { kind: 'sim', ref: 'judge/A', status: 'exists' } as const;
    const cells = rows.map(row => ({ cell: { id: row.cell, status: 'yellow', evidence: '#101', contract: { contract: 'goal-contract@1' as const, core: [{ id: 'C1', claim: `${row.cell} promise`, security4: 'none' as const, proof }], edges: [] } } as CellIn, facts: [{ pr: 101, merged: true, landedHead: old, files: ['src/A.ts'], receipt: null, securityFindings: [], binding: null } as PrFacts] }));
    const wanted = { main, cells }, policy = { parts: 8, servers: 4, timeoutMs: 60_000 };
    const host = () => ['other'];
    const measure = (proposal: Parameters<typeof measureOnHost>[0]['rows'][number], server: string, evidence: string, timeout: number) => {
      const remote = measureProposals({ repo, stateRoot, rows: [proposal], noStore: true, server }, { run: (checkout, _scene, seeds) => ({ status: seeds.length > 1 || proposal.cell === 'B' ? 'green' : 'red', firstRedLine: `${proposal.cell} promise broke`, runId: 'run', numbers: {} }) });
      return measureOnHost({ repo, stateRoot, rows: [proposal], host: server, evidenceOf: () => evidence, timeoutMs: timeout }, (() => ({ status: 'ok', stdout: JSON.stringify(remote), stderr: '', stdoutTruncated: false })) as never);
    };
    const run = await remeasureStale(stateRoot, repo, wanted, policy, { hosts: host, measure });
    expect(run).toMatchObject({ foundStale: 3, measured: 2, red: 1, green: 1, noLongerFits: 1, noServer: 0 });
    expect(readUndoStore(stateRoot).records).toHaveLength(5);
    expect(readFileSync(join(stateRoot, 'loop-agents/judge-butler/undo-remeasure/attempts.jsonl'), 'utf8')).toContain('take-out no longer fits');
    const again = await remeasureStale(stateRoot, repo, wanted, policy, { hosts: host, measure });
    expect(again).toMatchObject({ foundStale: 0, measured: 0 });
    const newestState = join(root, 'newest');
    const oldValid = { ...records[0]!, ...currentHashes(repo, main, 'judge/A', ['src/A.ts']), commit: main };
    writeUndoStore(newestState, rows.slice(0, 1), [oldValid, records[0]!]);
    expect(await remeasureStale(newestState, repo, { main, cells: cells.slice(0, 1) }, policy, { hosts: () => [] })).toMatchObject({ foundStale: 1, noServer: 1 });
    const emptyState = join(root, 'empty'); writeUndoStore(emptyState, rows.slice(0, 1), records.slice(0, 1));
    expect(await remeasureStale(emptyState, repo, { main, cells: cells.slice(0, 1) }, policy, { hosts: () => [] })).toMatchObject({ foundStale: 1, noServer: 1 });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
