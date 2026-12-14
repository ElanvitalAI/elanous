import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePregate, readLedger, type ConductorDeps, type PregateRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { ChecklistAddInput } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-PREGATE-RED-REPAIR',
  title: 'Route sealed pregate RED to retry or repair',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-13T00:01:00Z');
    const head = 'af20123456789abcdef0123456789abcdef01234a';
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    const starts: Array<[number, string]> = [];
    const cells: Array<{ version: string; cell: ChecklistAddInput }> = [];
    const evidence = new Map<number, { path: string; lastLine: string }>();
    const pregates: Record<string, PregateRow> = {};
    for (const [pr, focused, state] of [
      [81, 'src/search.test.ts:\n(fail) slow search [5001.00ms]\n  ^ this test timed out after 5000ms.\n\n 1 pass\n 1 fail\n', 'running'],
      [82, 'src/search.test.ts:\n(fail) slow search [5001.00ms]\n  ^ this test timed out after 5000ms.\nerror: expect(received).toBe(expected)\n(fail) fast invariant [0.12ms]\n\n 0 pass\n 2 fail\n', 'red'],
    ] as const) {
      const artifact = join(dir, String(pr));
      mkdirSync(artifact);
      const path = `/worker/pregate/${pr}/receipt.json`;
      const receipt = JSON.stringify({
        pr, head, status: 'RED', failure: 'FOCUSED_NEW_FAILURE',
        steps: [{ name: 'frozen-install', exit: 0 }, { name: 'focused', exit: 1 }, { name: 'baseline-focused', exit: 0 }],
        rawSha256: { 'focused.raw': hash(focused) },
      });
      writeFileSync(join(artifact, 'receipt.json'), receipt);
      writeFileSync(join(artifact, 'focused.raw'), focused);
      evidence.set(pr, { path, lastLine: JSON.stringify({ status: 'RED', head, receipt: path, receiptSha256: hash(receipt) }) });
      pregates[pr] = { pr, head, state, cell: null, world: null, version: '0.4.14', host: 'gate-a', tried: ['gate-a'],
        requeues: 0, at: now.toISOString(), startedAt: now.toISOString() };
    }
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates }));
    const d: ConductorDeps = {
      dir, now, runId: 'sim-pregate-red', policy: loadFleetConductorPolicy(),
      ports: {
        hosts: () => ['gate-a', 'gate-b'],
        pregatePoll: pr => {
          const entry = evidence.get(pr);
          return entry ? { rc: 1, lastLine: entry.lastLine } : null;
        },
        pregateRedEvidence: (pr, _host, path) => {
          if (evidence.get(pr)?.path !== path) return null;
          return { receipt: readFileSync(join(dir, String(pr), 'receipt.json'), 'utf8'), focused: readFileSync(join(dir, String(pr), 'focused.raw'), 'utf8') };
        },
        pregateStart: (pr, host) => { starts.push([pr, host]); return { ok: true, detail: 'started' }; },
        prView: () => ({ state: 'OPEN', isDraft: true, head }),
        addPregateRepair: (version, cell) => { cells.push({ version, cell }); },
        boards: () => ['0.4.14'], boardList: () => [], boardSet: () => false, throughput: () => ({ lands: 0, target: 0 }),
        brain: async () => null, accountPin: () => ({ account: null, why: 'sim' }),
        launch: () => ({ ok: false, detail: 'unused' }), readBatch: () => null, prReady: () => false, mail: () => false,
      },
    };

    nodePregate({ ...d, ports: { ...d.ports, hosts: () => ['gate-a'] } });
    const whileWaiting = readLedger(d).pregates['81']!;
    nodePregate(d);
    const afterFirstTick = readLedger(d).pregates['81']!;
    for (const minute of [2, 3, 4, 5]) nodePregate({ ...d, now: new Date(`2026-12-13T00:0${minute}:00Z`) });
    const afterRetries = readLedger(d).pregates;
    const got = {
      whileWaiting: [whileWaiting.state, whileWaiting.host, whileWaiting.requeues],
      firstRetry: [afterFirstTick.state, afterFirstTick.host, afterFirstTick.requeues, afterFirstTick.head],
      exhausted: [afterRetries['81']?.state, afterRetries['81']?.requeues],
      mixed: [afterRetries['82']?.state, afterRetries['82']?.requeues, afterRetries['82']?.repairCell],
      starts,
      cells: cells.map(({ version, cell }) => [version, cell.id, cell.dispatchKind, cell.source, cell.contract?.core[0]?.proof.ref, cell.doneProof?.command]),
    };
    const expected = {
      whileWaiting: ['queued', 'gate-a', 1],
      firstRetry: ['running', 'gate-b', 1, 'af20123456789abcdef0123456789abcdef01234a'],
      exhausted: ['error', 3],
      mixed: ['red', 0, 'LAND-REPAIR-82'],
      starts: [[81, 'gate-b'], [81, 'gate-a'], [81, 'gate-b']],
      cells: [['0.4.14', 'LAND-REPAIR-82', 'code', 'PR #82', 'supervisors/GOAL-LAND-REPAIR-82-PROOF', 'eln sim run supervisors/GOAL-LAND-REPAIR-82-PROOF --cell LAND-REPAIR-82']],
    };
    ctx.recorder.event('fleet.pregate-red-repair', got);
    return JSON.stringify(got) === JSON.stringify(expected) ? { ok: true } :
      { ok: false, reason: 'Sealed RED routing differed', diff: `expected ${JSON.stringify(expected)} got ${JSON.stringify(got)}` };
  },
}];
