import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePregate, readLedger, type ConductorDeps, type PregateRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { ChecklistAddInput } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

// FLEET-PREGATE-RED-REPAIR-CHECKLIST-ELAN: a sealed RED whose cell lives on an `elan` board used to fail «체크리스트 판이 아니다: elan»
// at `checklist add` every tick. The repair goal now resolves the board kind first: checklist → checklist add · elan → a repair goal row
// in the conductor ledger · unknown → one named refusal row (the pregate row ends `error`, no retry loop).
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-PREGATE-RED-REPAIR-CHECKLIST-ELAN-PROOF',
  title: 'Pregate RED repair resolves the board kind: checklist, elan, unknown',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-21T00:01:00Z');
    const head = 'af20123456789abcdef0123456789abcdef01234a';
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    const focused = 'src/search.test.ts:\nerror: expect(received).toBe(expected)\n(fail) fast invariant [0.12ms]\n\n 0 pass\n 1 fail\n';
    const lines = new Map<number, string>();
    const pregates: Record<string, PregateRow> = {};
    for (const [pr, version] of [[91, '0.4.22'], [92, 'elan'], [93, 'mystery']] as const) {
      mkdirSync(join(dir, String(pr)));
      const path = `/worker/pregate/${pr}/receipt.json`;
      const receipt = JSON.stringify({ pr, head, status: 'RED', failure: 'FOCUSED_NEW_FAILURE',
        steps: [{ name: 'focused', exit: 1 }, { name: 'baseline-focused', exit: 0 }], rawSha256: { 'focused.raw': hash(focused) } });
      writeFileSync(join(dir, String(pr), 'receipt.json'), receipt);
      writeFileSync(join(dir, String(pr), 'focused.raw'), focused);
      lines.set(pr, JSON.stringify({ status: 'RED', head, receipt: path, receiptSha256: hash(receipt) }));
      pregates[pr] = { pr, head, state: 'running', cell: null, world: null, version, host: 'gate-a', tried: ['gate-a'], requeues: 0, at: now.toISOString(), startedAt: now.toISOString() };
    }
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates }));
    const checklistAdds: Array<[string, ChecklistAddInput]> = [];
    const d: ConductorDeps = {
      dir, now, runId: 'sim-pregate-red-board-kind', policy: loadFleetConductorPolicy(),
      ports: {
        hosts: () => ['gate-a'],
        pregatePoll: pr => (lines.has(pr) ? { rc: 1, lastLine: lines.get(pr)! } : null),
        pregateRedEvidence: pr => ({ receipt: readFileSync(join(dir, String(pr), 'receipt.json'), 'utf8'), focused: readFileSync(join(dir, String(pr), 'focused.raw'), 'utf8') }),
        pregateStart: () => ({ ok: true, detail: 'started' }),
        prView: () => ({ state: 'OPEN', isDraft: true, head }),
        // the live port: `checklist add` refuses a version that is no checklist board
        addPregateRepair: (version, cell) => {
          if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`체크리스트 판이 아니다: ${version}`);
          checklistAdds.push([version, cell]);
        },
        boards: () => ['0.4.22'], boardList: () => [], boardSet: () => false, throughput: () => ({ lands: 0, target: 0 }),
        brain: async () => null, accountPin: () => ({ account: null, why: 'sim' }),
        launch: () => ({ ok: false, detail: 'unused' }), readBatch: () => null, prReady: () => false, mail: () => false,
      },
    };

    nodePregate(d);
    nodePregate({ ...d, now: new Date('2026-12-21T00:02:00Z') });
    const l = readLedger(d);
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as { kind: string; pr?: number });
    const elanGoal = l.goals['LAND-REPAIR-92'];
    const got = {
      checklist: [l.pregates['91']?.state, l.pregates['91']?.repairCell, checklistAdds.map(([v, c]) => [v, c.id])],
      elan: [l.pregates['92']?.state, l.pregates['92']?.repairCell, elanGoal?.kind, elanGoal?.status, elanGoal?.version, elanGoal?.repairHead,
        (elanGoal?.contract as { core?: Array<{ proof: { ref: string } }> } | undefined)?.core?.[0]?.proof.ref],
      unknown: [l.pregates['93']?.state, l.pregates['93']?.repairCell ?? null, l.pregates['93']?.why, l.goals['LAND-REPAIR-93'] ?? null],
      events: events.filter(e => e.pr === 93 && e.kind === 'pregate-red-repair-refused').length,
      failed: events.filter(e => e.kind === 'pregate-red-repair-failed').length,
    };
    const expected = {
      checklist: ['red', 'LAND-REPAIR-91', [['0.4.22', 'LAND-REPAIR-91']]],
      elan: ['red', 'LAND-REPAIR-92', 'land-repair', 'routed', 'elan', head, 'supervisors/GOAL-LAND-REPAIR-92-PROOF'],
      unknown: ['error', null, 'Pregate RED repair refused: unknown board kind for version «mystery»', null],
      events: 1,
      failed: 0,
    };
    ctx.recorder.event('fleet.pregate-red-repair-board-kind', got);
    return JSON.stringify(got) === JSON.stringify(expected) ? { ok: true } :
      { ok: false, reason: 'Board kind routing differed', diff: `expected ${JSON.stringify(expected)} got ${JSON.stringify(got)}` };
  },
}];
