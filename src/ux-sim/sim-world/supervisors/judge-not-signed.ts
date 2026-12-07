import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { judgeRows } from '../../../kit/qa-ledger/ledger.js';
import type { SimWorldScenario } from '../types.js';

export async function runUnsignedJudgeWindow(seed: number, withDesk: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'judge-not-signed-'));
  try {
    const start = Date.UTC(2026, 11, 6);
    const at = (minute: number) => new Date(start + minute * 60_000);
    const memory = fileMemory(root);
    const repairable = Array.from({ length: 12 }, (_, i) => `QA-${seed}-RUN-${i}-E4`);
    const ownerBlocked = Array.from({ length: 6 }, (_, i) => `QA-${seed}-OWNER-${i}-E4`);
    const cells = new Map<string, CellIn>([...repairable, ...ownerBlocked].map(id => [
      id, { id, title: id, status: 'yellow', doneCriterion: repairable.includes(id) ? 'bun test src/kit/qa-ledger/ledger.test.ts' : 'Evidence required' },
    ]));
    const submitted: string[] = [];
    const ports: ButlerPorts = {
      memory, merged: new Set(), readCell: id => cells.get(id) ?? null, freshFacts: () => new Map(),
      sign: (id, evidence) => { cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }); },
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
      ...(withDesk ? { desk: {
        submit(kind, params) {
          if (kind !== 'e4-evidence' || !cells.has(params.cell!)) throw new Error('Unexpected evidence job');
          submitted.push(params.cell!);
          return { key: params.cell!, status: 'queued', attempt: 1, reused: false, requeued: false };
        },
        collect: () => [],
      } } : {}),
    };
    const tick = (minute: number) => runTick({
      now: at(minute), version: '0.4.7', cells: [...cells.values()], prFacts: new Map(), holds: [], blocks: [], hands: [],
    }, ports);
    await tick(1);
    await tick(2); // A tick before the receipts land must not dispatch the same work again.
    for (const id of submitted) {
      cells.set(id, { ...cells.get(id)!, evidence: `E4 test 층 — runId synthetic-${id} · 칸 ${id} · rc 0 (evidence run · synthetic/test)` });
    }
    const { signed } = await tick(3);
    const rows = judgeRows(memory.cases(200), {
      sinceMs: +at(0), untilMs: +at(180), refusedKinds: ['not-signed'], signKinds: ['sign'],
    }, { cos: [], docPrefixes: [], machines: new Set() });
    return { submitted, signed, repairable, ownerBlocked, unanswered: rows.filter(row => row.unanswered).map(row => row.cell) };
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'QA-UP-JUDGE-NOT-SIGNED-D7DF77',
  title: 'Own E4 evidence runs cut unanswered judge questions below half in equal three-hour windows',
  async run(ctx) {
    const before = await runUnsignedJudgeWindow(ctx.seed, false);
    const after = await runUnsignedJudgeWindow(ctx.seed, true);
    ctx.recorder.event('judge-not-signed:window', {
      minutes: 180, before: before.unanswered.length, after: after.unanswered.length, signed: after.signed.length,
    });
    const ok = before.unanswered.length === 18
      && after.signed.length === 12
      && after.unanswered.length * 2 < before.unanswered.length;
    return ok ? { ok: true } : {
      ok: false,
      reason: 'unanswered-threshold',
      diff: `Unanswered before: ${before.unanswered.length}, after: ${after.unanswered.length}, signed: ${after.signed.length}`,
    };
  },
}];
