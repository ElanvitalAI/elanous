// COUNCIL-DECIDES-BUT-DOES-NOT-ACT: the CEO wants to read the councils' decisions before anything they decide is carried out (12-23).
// The three shipped council graphs run on one stuck stage with the value off, then the same meetings again with it on.
// Made by the scene: the stage numbers, the overlap map of two queued PRs, the chair's answer and one order left over from an earlier
// meeting. The graphs, nodes, ledgers, doors and readers are the real ones.
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { COUNCIL_ACTS_KEY, councilExecutes, isCouncilRx, proposalsPath, type Proposal } from '../../../kit/council-acts/index.js';
import { appendRx, loadElanLedgerPolicy, readRx, rxPath, rxRow, withdrawRx } from '../../../kit/elan-ledger/index.js';
import { liveOwedCells, owedRx } from '../../../kit/elan-organ/rx-actor.js';
import { buildOverlapMap, loadOverlapPolicy } from '../../../kit/feature-overlap/index.js';
import { runFlowNode } from '../../../kit/flow-council/node.js';
import { readRuntimePins } from '../../../kit/lane-pins/index.js';
import { loadLivenessPolicy } from '../../../kit/pin-liveness/index.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { resolveOpsValues } from '../../../kit/ops-values/reader.js';
import type { SimWorldScenario } from '../types.js';

const MIN = 60_000;
const stage = (id: string, owner: string, lever: string, red: boolean, value: number, queue: number) =>
  ({ id, label: id, owner, lever, red, value, target: 50, queue, queueNeed: 5, queueAgeMin: 30, starved: false, why: `${value} of 50`, action: lever, below: red, room: 4 });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COUNCIL-DECIDES-BUT-DOES-NOT-ACT',
  title: 'With one value off the councils meet, decide and write it down, and no value, order or mail leaves them; only a CEO line turns it on',
  async run({ universeRoot: root, recorder }) {
    const env = { dir: process.env.ELANOUS_STATE_DIR, source: process.env.ELANOUS_STATE_DIR_SOURCE, home: process.env.HOME };
    process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit'; process.env.HOME = join(root, 'home');
    const before = getElanousConfigDirOverride(), origin = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    try {
      for (const d of ['stage-capacity', 'flow-council', 'home/.elanous']) mkdirSync(join(root, d), { recursive: true });
      const readings = join(root, 'readings.json'), ledger = loadElanLedgerPolicy(), now = Date.now();
      const tc = rxPath(root, 'organ', { organ: 'tc' }, ledger);
      writeFileSync(readings, '{}');
      writeFileSync(join(root, 'stage-capacity/latest.json'), JSON.stringify({ at: new Date(now).toISOString(), verdict: { front: 'pregate' }, organs: [], requests: [], rates: {}, aux: {},
        stages: [stage('pregate', 'GATE-DESK', 'gate-room-request', true, 23, 21), stage('land', 'TRAIN-MANAGER', 'land-repair-lane', false, 60, 3)] }));
      const order = (id: string) => rxRow({ id, elan: 'TC', kpi: 'pregate_throughput', symptom: 'pregate is slow', actor: 'GATE-DESK', door: 'gate-room-request',
        due: new Date(now + 60 * MIN).toISOString(), verify: 'pregate_throughput >= 50' }, new Date(now), ledger);
      const old = 'tc:stage-capacity:stage:pregate@2026-12-22T23:41', own = 'tc:stage-jam:pregate@2026-12-22T23:41';
      appendRx(tc, [order(old), order(own)]);
      const run = async (graph: string, deps: object = {}) => {
        const r = await runGraph(resolve(import.meta.dir, `../../../../graphs/triggers/${graph}.yaml`), { input: { vars: { stateRoot: root, readingsFile: readings } }, deps: { root, ...deps }, pinChildUniverse: true, quiet: true } as never) as { status: string };
        if (r.status !== 'done') throw new Error(`${graph} ended ${r.status}: ${JSON.stringify(r).slice(0, 1500)}`);
      };
      mkdirSync(join(root, 'land-graph/train'), { recursive: true });
      writeFileSync(join(root, 'land-graph/train/hq-lane.queue'), '12|ready\n11|ready\n');
      const map = () => buildOverlapMap([11, 12].map(pr => ({ id: `pr:${pr}`, pr, head: `h${pr}`, stage: 'landing-queue' as const, files: ['hot.ts'], evidence: [{ source: 'push' as const, atMs: Date.now() }] })),
        loadOverlapPolicy(), loadLivenessPolicy(), Date.now(), () => ['hot.ts']);
      const flow = () => run('flow-council', {
        runBash: async (_: string, opts: { env?: Record<string, string> }) => ({ stdout: JSON.stringify(await runFlowNode(JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')), Date.now(), { map: map(), version: null, unmeasured: [] })), stderr: '', exitCode: 0 }),
        callLLM: async () => JSON.stringify({ choice: 'land-order', rationale: 'Two queued PRs change one file', confidence: 1 }),
      });
      const mails = () => { const p = join(root, 'msg/messages.db'); if (!existsSync(p)) return 0; const db = new Database(p, { readonly: true });
        try { return (db.query('SELECT count(*) AS n FROM msg_messages').get() as { n: number }).n; } finally { db.close(); } };
      const lines = <T>(p: string): T[] => existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as T) : [];
      const meet = async () => {
        const known = lines(proposalsPath(root)).length;
        await run('pipeline-council'); await run('capacity-council'); await run('pipeline-council-check'); await flow();
        const said = lines<Proposal>(proposalsPath(root)).slice(known);
        return { values: resolveOpsValues(root).rows.filter(r => r.key !== COUNCIL_ACTS_KEY).length, orders: readRx(tc).length, mails: mails(), pins: readRuntimePins(root, Date.now()).length,
          chosen: lines<{ kind: string; executed?: boolean }>(join(root, 'flow-council/decisions.jsonl')).map(d => [d.kind, d.executed]),
          acts: lines(join(root, 'cos/council/acts.jsonl')).length, councils: [...new Set(said.map(p => p.council))].sort(),
          whole: said.every(p => p.cause && p.action && p.expected && Date.parse(p.checkAt) > Date.parse(p.at)),
          asked: owedRx(root, 'GATE-DESK', ['tc']).rows.map(r => isCouncilRx(r.id)), minutes: lines(join(root, 'cos/council/minutes.jsonl')).length };
      };

      const off = await setOpsValue({ key: COUNCIL_ACTS_KEY, value: false, by: 'OP', why: 'CEO 12-23' }, { stateRoot: root });
      const held = await meet();
      recorder.event('council.held', held);
      const wantHeld = { values: 0, orders: 2, mails: 0, pins: 0, chosen: [['land-order', false]], acts: 0, councils: ['capacity', 'flow', 'pipeline'], whole: true, asked: [false], minutes: 1 };
      if (!off.ok || JSON.stringify(held) !== JSON.stringify(wantHeld)) return { ok: false, reason: 'A held council acted, or did not write what it would do', diff: JSON.stringify({ off, held, wantHeld }) };

      // Nobody but the CEO's line turns it on, and the operating house starts from off.
      const noQuote = await setOpsValue({ key: COUNCIL_ACTS_KEY, value: true, by: 'TC', why: 'ready' }, { stateRoot: root });
      const stillOff = councilExecutes(root);
      mkdirSync(join(root, 'home/.elanous'), { recursive: true });
      const house = councilExecutes(join(root, 'home/.elanous'), Date.now(), join(root, 'home/.elanous'));

      // Taken back: closed, and neither failed nor done. The organ's own order stays, and so does one its owner has already carried out.
      const ran = 'tc:stage-capacity:stage:pregate@2026-12-22T22:41';
      appendRx(tc, [{ ...order(ran), status: 'done' }]);
      const back = withdrawRx(root, 'organ', { organ: 'tc' }, r => isCouncilRx(r.id), 'OP', 'CEO 12-23', new Date());
      const after = Object.fromEntries(readRx(tc).map(r => [r.id, r.status]));
      appendRx(tc, [{ ...order(`${old}:b`), status: 'failed', why: 'withdrawn: written before the status existed' }]);
      const legacy = readRx(tc).find(r => r.id === `${old}:b`)?.status;

      const on = await setOpsValue({ key: COUNCIL_ACTS_KEY, value: true, by: 'DIRECTOR', why: 'CEO «yes»' }, { stateRoot: root });
      // The same meetings with the value on: each council's own door opens (this house is not the operating one, so a readings file does not close them), so the empty ledgers above were the value's doing.
      const known = lines(proposalsPath(root)).length;
      await run('pipeline-council'); await flow();
      const live = { chosen: lines<{ executed?: boolean }>(join(root, 'flow-council/decisions.jsonl')).at(-1)?.executed, pins: readRuntimePins(root, Date.now()).length,
        acted: lines(join(root, 'cos/council/acts.jsonl')).length > 0, ordered: readRx(tc).length > 4, door: lines<{ kind?: string }>(join(root, 'cos/council/acts.jsonl')).some(a => a.kind === 'door'), proposals: lines(proposalsPath(root)).length - known };
      const seen = { noQuote: noQuote.ok, stillOff, house, back, after, legacy, on: on.ok, moved: resolveOpsValues(root).rows.some(r => r.by === 'TC'), live, cells: liveOwedCells(root, 'GATE-DESK', '0.4.25', ['tc']).size };
      recorder.event('council.on', seen);
      const want = { noQuote: false, stillOff: false, house: false, back: [old], after: { [old]: 'withdrawn', [own]: 'open', [ran]: 'done' }, legacy: 'withdrawn', on: true, moved: true, live: { chosen: true, pins: 1, acted: true, ordered: true, door: true, proposals: 0 }, cells: 0 };
      return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'The value, the CEO line or the take-back does not hold', diff: JSON.stringify({ seen, want }) };
    } finally {
      if (before) setElanousConfigDir(before, origin); else resetElanousConfigDir();
      for (const [k, v] of [['ELANOUS_STATE_DIR', env.dir], ['ELANOUS_STATE_DIR_SOURCE', env.source], ['HOME', env.home]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  },
}];
