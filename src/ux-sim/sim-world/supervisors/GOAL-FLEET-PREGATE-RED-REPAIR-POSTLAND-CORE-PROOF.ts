import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ledgerPath, loadFleetConductorPolicy, nodePregate, readLedger, type ConductorDeps, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadRepairCellPolicy } from '../../../land-graph/repair-cell.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-PREGATE-RED-REPAIR-POSTLAND-CORE-PROOF',
  title: 'A sealed RED respects the repair history, rewrite limit and human handoff',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-21T00:01:00Z');
    const host = `sim-${ctx.seed}`;
    const hash = (s: string) => createHash('sha256').update(s).digest('hex');
    const focused = 'src/search.test.ts:\nerror: expect(received).toBe(expected)\n(fail) fast invariant [0.12ms]\n\n 0 pass\n 1 fail\n';
    const policy = loadFleetConductorPolicy();
    const max = policy.autopsy.reauthorMax!;
    const { idPrefix, owner } = loadRepairCellPolicy().cell;
    const id = (pr: number) => idPrefix + pr;
    const mail: Array<[string, string, string]> = [];
    const adds: string[] = [];
    let head = '', receipt = '', lastLine = '';
    const d: ConductorDeps = {
      dir, now, runId: ctx.scenarioId, policy,
      ports: {
        hosts: () => [host], pregatePoll: () => ({ rc: 1, lastLine }),
        pregateRedEvidence: () => ({ receipt, focused }),
        pregateStart: () => ({ ok: true, detail: 'started' }), prView: () => ({ state: 'OPEN', isDraft: true, head }),
        addPregateRepair: (_, cell) => { adds.push(cell.id); },
        boards: () => [], boardList: () => [], boardSet: () => false, throughput: () => ({ lands: 0, target: 0 }),
        brain: async () => null, accountPin: () => ({ account: null, why: 'sim' }),
        launch: () => ({ ok: false, detail: 'unused' }), readBatch: () => null, prReady: () => false,
        mail: (key, _, to, body) => { mail.push([key, to, body]); return true; },
      },
    };
    function red(pr: number, revision: number, patch?: Partial<GoalRow>, version = 'elan') {
      head = hash(`${ctx.seed}-${revision}`).slice(0, 40);
      receipt = JSON.stringify({ pr, head, status: 'RED', failure: 'FOCUSED_NEW_FAILURE',
        steps: [{ name: 'focused', exit: 1 }, { name: 'baseline-focused', exit: 0 }], rawSha256: { 'focused.raw': hash(focused) } });
      lastLine = JSON.stringify({ status: 'RED', head, receipt: `/worker/pregate/${pr}/receipt.json`, receiptSha256: hash(receipt) });
      const l = readLedger(d);
      if (patch) Object.assign(l.goals[id(pr)]!, patch);
      l.pregates[pr] = { pr, head, state: 'running', cell: null, world: null, version, host, tried: [host], requeues: 0,
        at: now.toISOString(), startedAt: now.toISOString() };
      writeFileSync(ledgerPath(d), JSON.stringify(l));
      nodePregate(d);
      nodePregate(d);
      return readLedger(d).goals[id(pr)]!;
    }

    const previous = { at: '2026-12-20T00:00:00Z', attempts: 1, host, cls: 'infra' };
    const history = { attempts: 2, reauthors: max - 1, revived: previous, failureHistory: ['old failure'], goal: 'old text' };
    const first = red(91, 1);
    const same = red(91, 1, { ...history, status: 'done' });
    const revived = red(91, 2);
    const newHead = head;
    const spent = red(91, 3, { status: 'failed', goal: 'last text' });
    const digest = hash(receipt);
    const held = red(91, 4);
    const headForFourth = head;
    const cards = (['card', 'carded'] as const).map((status, i) => {
      const pr = 92 + i;
      const initial = red(pr, 1);
      const row = red(pr, 2, { ...history, status });
      const replay = red(pr, 2);
      return row.status === status && row.repairHead === initial.repairHead && row.reauthors === max - 1 &&
        row.goal === history.goal && row.failureHistory?.[0] === 'old failure' && row.revived?.at === previous.at &&
        replay.pregateReds?.length === 1 && replay.pregateReds[0]?.head === head;
    });
    red(94, 1, undefined, '0.4.23');
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const checks = {
      same: same.status === 'done' && same.reauthors === max - 1 && same.goal === history.goal,
      revive: revived.status === 'routed' && revived.reauthors === max && revived.attempts === history.attempts &&
        revived.repairHead === newHead && !revived.goal && revived.failureHistory?.[0] === 'old failure' &&
        revived.revivedHistory?.length === 2 && revived.revivedHistory[0]?.at === previous.at &&
        revived.revivedHistory[1]?.attempts === history.attempts && !!revived.revivedHistory[1]?.by &&
        JSON.stringify(revived.contract) === JSON.stringify(first.contract),
      spent: spent.status === 'failed' && held.status === 'failed' && held.goal === 'last text' && held.reauthors === max &&
        held.repairHead === newHead && held.pregateReds?.some(e => e.digest === digest) && held.pregateReds.at(-1)?.head === headForFourth,
      cards: cards.every(Boolean),
      incidents: mail.length === 3 && [91, 92, 93].every(pr => mail.some(([, to, body]) => to === owner && body.includes(id(pr)))),
      routes: events.filter(e => e.kind === 'pregate-red-repair').length === 5,
      checklist: adds.length === 1 && adds[0] === id(94) && !readLedger(d).goals[id(94)],
    };
    ctx.recorder.event('fleet.pregate-red-revival', checks);
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, reason: 'Pregate repair invariants failed', diff: JSON.stringify(checks) };
  },
}];
