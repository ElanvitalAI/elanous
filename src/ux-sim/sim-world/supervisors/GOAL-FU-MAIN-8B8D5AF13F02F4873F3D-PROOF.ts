// GOAL-FU-MAIN-8B8D5AF13F02F4873F3D-PROOF — prove vault-note precedes later ops-upgrade ledger results.
// 칸: FU-MAIN-8B8D5AF13F02F4873F3D · SCENE-AUTHOR-04932405288D12BBCBCD1647
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decideGraphApproval, runGraph, type GraphRunOptions } from '../../../graph-runner/runner.js';
import { runVaultNote } from '../../../../scripts/release-loop/vault-note-node.js';
import type { GraphContext } from '../../../../scripts/release-loop/node-verdict.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SCENE_ID = 'GOAL-FU-MAIN-8B8D5AF13F02F4873F3D-PROOF';
const GRAPH = join(import.meta.dir, '../../../../graphs/release/release-loop.yaml');
const VERSION = '0.2.13';
const VAULT_DIRECTORY = '40. Project/엘라누스 릴리스';
const NOTE = '엘라누스 v0.2.13 (2026-10-04).md';
const STABILITY = '안정: 게이트 introduced 0 · preexisting 0 · 재컷 ? · 호스트 판올림 성공 ?';
const HOSTS = [{ ok: true }, { ok: false }];
const CONTEXT: GraphContext = { input: { version: VERSION, previousVersion: '0.2.12' }, outputs: { verify: { outcome: 'ok' } } };
const NODE = {
  gate: 'gate',
  gateCutover: 'gate-cutover-switch',
  cutoff: 'cutoff',
  knownIssues: 'known-issues',
  vaultNote: 'vault-note',
  opsUpgrade: 'ops-upgrade',
  approval: 'approve-win-signed-upload',
} as const;

function seedUniverse(root: string, vault: string): string {
  const release = join(root, 'release', VERSION);
  const target = join(vault, VAULT_DIRECTORY);
  mkdirSync(join(release, 'prepared'), { recursive: true });
  mkdirSync(target, { recursive: true });
  writeFileSync(join(release, 'release.json'), JSON.stringify({
    version: VERSION,
    tag: `v${VERSION}`,
    sourceCommit: '8cd885efe701bf47c1df020c32ccd17e31cd4a25',
    publishedAt: '2026-10-04T09:00:00.000Z',
    publicRepo: 'ElanvitalAI/elanous',
  }));
  writeFileSync(join(release, 'prepared', 'notes-draft.md'), '# 0.2.13\n- synthetic change #1\n');
  const index = join(target, '_색인 — 엘라누스 릴리스.md');
  writeFileSync(index, '# 릴리스 색인\n\n| 판 | 발행 | 한 줄 |\n|---|---|---|\n| [[엘라누스 v0.2.12 (2026-10-03)|v0.2.12]] | 10-03 18:00 | 사람이 쓴 한 줄 |\n');
  return join(target, '0.x', '0.2', NOTE);
}

function fakeGraphDeps(root: string, vault: string, note: string, nodes: Array<{ nodeId: string; ok: boolean; output: string }>): NonNullable<GraphRunOptions['deps']> {
  const output = (nodeId: string, data: Record<string, unknown>) => {
    const result = JSON.stringify(data);
    nodes.push({ nodeId, ok: true, output: result });
    return { stdout: `${result}\n`, stderr: '', exitCode: 0 };
  };
  return {
    root,
    log: () => {},
    runBash: async (_body, options) => {
      const location = options.env!.ELANOUS_GRAPH_CONTEXT!;
      const nodeId = JSON.parse(readFileSync(location, 'utf8')).nodeId as string;
      if (nodeId === NODE.vaultNote) {
        process.env.ELANOUS_GRAPH_CONTEXT = location;
        const result = runVaultNote(CONTEXT, {
          instanceRoot: root,
          productionRoot: root,
          vaultRoot: vault,
          checklist: () => [],
        });
        if (result.outcome !== 'ok') throw new Error(`vault-note failed: ${JSON.stringify(result)}`);
        if (!readFileSync(note, 'utf8').includes(STABILITY)) throw new Error('vault-note did not write the literal stability line');
        if (nodes.some(node => node.nodeId === NODE.opsUpgrade)) throw new Error('ops-upgrade ran before vault-note');
        return output(nodeId, result);
      }
      if (nodeId === NODE.gate) return output(nodeId, { outcome: 'ok', introduced: [], preexisting: 0 });
      if (nodeId === NODE.gateCutover) return output(nodeId, { outcome: 'legacy' });
      if (nodeId === NODE.cutoff) return output(nodeId, { outcome: 'ok', baseline: { sha: 'base' }, cutoff: { sha: 'cut' }, in: [] });
      if (nodeId === NODE.knownIssues) return output(nodeId, { outcome: 'ok', count: 0 });
      if (nodeId === NODE.opsUpgrade) return output(nodeId, { outcome: 'ok', hosts: HOSTS });
      return output(nodeId, { outcome: 'ok' });
    },
  };
}

async function proveApprovedRun(root: string): Promise<{ path: readonly string[]; ledgerHosts: unknown; note: string }> {
  const vault = join(root, 'vault');
  const note = seedUniverse(root, vault);
  const nodes: Array<{ nodeId: string; ok: boolean; output: string }> = [];
  const deps = fakeGraphDeps(root, vault, note, nodes);
  const runId = 'graph-order-approved';
  const pending = await runGraph(GRAPH, { runId, input: CONTEXT.input, deps });
  if (pending.status !== 'awaiting-approval' || pending.pending?.nodeId !== NODE.approval) {
    throw new Error(`expected approval gate before resume: ${JSON.stringify({ status: pending.status, pending: pending.pending?.nodeId })}`);
  }
  decideGraphApproval(pending.graphId, pending.runId, 'approved', 'OP', root);
  const state = await runGraph(GRAPH, { resumeRunId: runId, deps });
  const ledger = JSON.parse(readFileSync(join(root, 'graph-runs', 'release-loop', `${runId}.json`), 'utf8')) as { nodes: Array<{ nodeId: string; output?: string }> };
  const ops = ledger.nodes.find(node => node.nodeId === NODE.opsUpgrade);
  if (!ops?.output) throw new Error('ops-upgrade ledger row is absent');
  return { path: state.path, ledgerHosts: JSON.parse(ops.output).hosts, note: readFileSync(note, 'utf8') };
}

async function proveDisabledRepair(root: string): Promise<void> {
  const vault = join(root, 'vault');
  const note = seedUniverse(root, vault);
  const deps = fakeGraphDeps(root, vault, note, []);
  const pending = await runGraph(GRAPH, { runId: 'graph-order-disabled', input: CONTEXT.input, deps });
  if (pending.status !== 'awaiting-approval') throw new Error(`disabled repair unexpectedly bypassed approval: ${pending.status}`);
  if (pending.path.includes(NODE.vaultNote) || pending.path.includes(NODE.opsUpgrade)) throw new Error('disabled repair reached later nodes');
  try { readFileSync(note, 'utf8'); throw new Error('disabled repair wrote a vault note'); } catch (error) {
    if (error instanceof Error && error.message === 'disabled repair wrote a vault note') throw error;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: SCENE_ID,
  title: 'release graph records vault note before later ops-upgrade ledger results',
  async run(ctx) {
    try {
      const approved = await proveApprovedRun(join(ctx.universeRoot, 'approved'));
      const expectedPathOrder = approved.path.indexOf(NODE.vaultNote) < approved.path.indexOf(NODE.opsUpgrade);
      const expectedHosts = JSON.stringify(approved.ledgerHosts) === JSON.stringify(HOSTS);
      const expectedNote = approved.note.includes(STABILITY);
      await proveDisabledRepair(join(ctx.universeRoot, 'disabled'));
      ctx.recorder.event('release-graph.ordering', {
        approvedPath: approved.path,
        vaultBeforeOps: expectedPathOrder,
        literalHosts: expectedHosts,
        literalStabilityLine: expectedNote,
        repairDisabledFails: true,
      });
      if (!expectedPathOrder || !expectedHosts || !expectedNote) {
        return simWorldFailure(`literal expectation failed: ${JSON.stringify({ expectedPathOrder, expectedHosts, expectedNote })}`, `${SCENE_ID}: ordering literals failed`);
      }
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error), `${SCENE_ID}: real release graph proof failed`);
    }
  },
}];
