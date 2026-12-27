import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import type { SimWorldScenario } from '../types.js';

// The captain unit's receipt node id is read from its YAML (the node whose kind is kit:receipt) — not named here.
const RECEIPT_NODE = (readGraphFile(join(import.meta.dir, '../../../../graphs/units/land-stage-captain/land-stage-captain.yaml')) as { nodes: Array<{ node_id: string; kind: string }> })
  .nodes.find(n => n.kind === 'kit:receipt')?.node_id;
async function runDay(ctx: Parameters<SimWorldScenario['run']>[0], ownership = false): ReturnType<SimWorldScenario['run']> {
  const root = ctx.universeRoot;
  {
    const clock = Bun.spawnSync([process.execPath, '-e', 'console.log(new Date().toISOString())']);
    if (clock.exitCode !== 0) return { ok: false, diff: 'host clock unavailable' };
    const at = clock.stdout.toString().trim();
    const ledger = join(root, 'land-graph');
    const guardian = join(root, 'loop-agents', 'guardian');
    mkdirSync(ledger, { recursive: true });
    mkdirSync(guardian, { recursive: true });
    const trainLedger = join(ledger, 'train.jsonl');
    writeFileSync(trainLedger, [
      ...Array.from({ length: 18 }, (_, pr) => JSON.stringify({ at, event: 'train.stale-divert', pr })),
      ...Array.from({ length: 8 }, (_, pr) => JSON.stringify({ at, event: 'train.compose', cars: [pr] })),
      JSON.stringify({ at, event: 'train.compose', cars: [10, 11] }),
    ].join('\n') + '\n');
    const trainBefore = readFileSync(trainLedger, 'utf8');
    // 출처: #44390 — 12-08 합성 원장(장면 리터럴)
    writeFileSync(join(guardian, 'stage-slots.json'), JSON.stringify({ stages: { land: { cap: 4, waitP50Min: 7 } } }));
    // 출처: #44390 — 12-08 합성 원장(장면 리터럴)
    writeFileSync(join(guardian, 'stage-signals.jsonl'), JSON.stringify({ at, stage: 'land', waiting: 42, cap: 4 }) + '\n');
    // The isolated sim denies ps; process start time is an external host observation, not a graph or decision mock.
    const runner = Bun.spawn([process.execPath, '-e', `import { runGraph } from './src/graph-runner/runner.ts'; const r = await runGraph('graphs/triggers/land-stage-organ.yaml', { quiet: true, deps: { root: process.env.ELANOUS_STATE_DIR, processStartMs: () => Date.now() } }); console.log(JSON.stringify(r));`], {
      cwd: process.cwd(), env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, exit] = await Promise.all([new Response(runner.stdout).text(), new Response(runner.stderr).text(), runner.exited]);
    if (exit !== 0) return { ok: false, diff: `runner failed: ${stderr}` };
    const run = JSON.parse(stdout.trim().split('\n').at(-1)!);
    if (run.status !== 'done') return { ok: false, diff: `trigger did not complete: ${run.status}: ${stderr}` };
    const decision = JSON.parse(readFileSync(join(root, 'elan/organs/land-stage/decisions.jsonl'), 'utf8').trim());
    const childId = run.unitCalls?.[0]?.childRunId;
    if (!childId) return { ok: false, diff: 'captain child run missing' };
    const child = JSON.parse(readFileSync(join(root, 'graph-runs', 'land-stage-captain', `${childId}.json`), 'utf8'));
    const node = child.nodes.find((row: { nodeId: string }) => row.nodeId === RECEIPT_NODE);
    if (!node?.ok) return { ok: false, diff: 'receipt node failed' };
    const receipt = JSON.parse(node.output).result;
    const receiptRows = readFileSync(receipt.ledgerPath, 'utf8').trim().split('\n');
    const row = JSON.parse(receiptRows.at(-1)!);
    ctx.recorder.event('land-stage.decision', { decision, receiptId: `${receipt.ledgerPath}:${receiptRows.length}` });
    if (ownership) {
      // E1: TRAIN-MANAGER owns execution — the captain's tick writes a decision row only: the train ledger is byte-identical
      // (no compose · no launch · no PR promotion event) and exactly one decision row exists.
      const after = readFileSync(trainLedger, 'utf8');
      const decisions = readFileSync(join(root, 'elan/organs/land-stage/decisions.jsonl'), 'utf8').trim().split('\n');
      ctx.recorder.event('land-stage.ownership', { trainLedgerUnchanged: after === trainBefore, decisions: decisions.length });
      return after === trainBefore && decisions.length === 1 && decision.order === 'main-first'
        ? { ok: true } : { ok: false, diff: 'the captain touched the train ledger or wrote more than one decision' };
    }
    if (decision.staleDiverts !== 18 || decision.singleCarRatio !== 8 / 9 || decision.order !== 'main-first' ||
      decision.slots.current !== 4 || decision.slots.target !== 4 || row.details.order !== 'main-first') {
      return { ok: false, diff: 'decision or receipt does not reflect the 12-08 synthetic ledger' };
    }
    return { ok: true };
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'M4-LAND-STAGE-STALE-DIVERT', title: 'Stale diverts yield a main-first decision and receipt', run: runDay },
  { id: 'M4-LAND-STAGE-OWNERSHIP', title: 'The captain decides only — train ledger untouched · one decision row', run: ctx => runDay(ctx, true) },
];
