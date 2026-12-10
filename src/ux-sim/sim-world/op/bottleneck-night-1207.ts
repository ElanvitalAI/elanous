import { join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { deepStrictEqual, ok } from 'node:assert/strict';
import { CommitmentLedger } from '../../../commitment/ledger.js';
import { choose, decide, draft, type Facts } from '../../../kit/bottleneck-doctor/index.js';
import { cycle, doctorHome, handoff, verify } from '../../../kit/bottleneck-doctor/cycle.js';
import { livePorts, loadDoctor, reviewHealth } from '../../../kit/bottleneck-doctor/live.js';
import { classifyIdleLive } from '../../../fed-state/idle-live.js';
import type { SimWorldScenario } from '../types.js';

const start = Date.parse('2026-12-07T09:36:00+09:00');
const minute = 60_000;
const read = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;
const rows = <T>(path: string): T[] => existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as T) : [];

export async function exercise(root: string) {
  const { policy, risk, targets, owners } = loadDoctor();
  const idleHands = classifyIdleLive({
    panes: [{ seat: 'HAND-04', state: 'IDLE', sinceMs: start }, { seat: 'HAND-15', state: 'IDLE', sinceMs: start }],
    cells: [], leases: [], nowMs: start, isHand: seat => seat.startsWith('HAND-'), hasWork: () => true,
  });
  deepStrictEqual(idleHands?.idleWithWork.map(hand => hand.seat), ['HAND-04', 'HAND-15']);
  const tick = (scene: string, offset: number, metrics: Facts['metrics'], hosts: string[] = []) => {
    const home = join(root, scene);
    const at = start + offset * minute;
    const atIso = new Date(at).toISOString();
    const facts: Facts = { at, throughputAt: atIso, overloadedHosts: hosts, risk: { at: atIso, schema: 'risk-phase@1', phase: scene, sources: {} },
      metrics: { idle_with_work: 0, stalled_hands: 0, pregate_waiting: 0, review_tick_health: 0,
        greens_per_hour: 14, lands_per_hour: 52, host_load_per_cpu: 0.7,
        'target:greens_per_hour': 10, 'target:lands_per_hour': 50, ...metrics } };
    const selection = decide(facts, policy, risk, targets, owners);
    const candidate = selection.candidates[0];
    const ports = livePorts(home, at);
    const report = cycle(home, facts, candidate, draft(candidate, at, policy), policy, ports);
    handoff(home, verify(home, facts, policy, ports), ports);
    return { ...report, stage: candidate?.stage, selection };
  };
  const commitment = (id: string) => new CommitmentLedger({ root: join(root, id, 'commitments') }).list('COS');
  const notices = (id: string) => rows<{ to: string; body: string }>(join(doctorHome(join(root, id)), 'notices.jsonl'));

  const first = tick('idle', 0, { idle_with_work: idleHands!.idleWithWork.length });
  deepStrictEqual(first.stage, 'supply');
  for (let t = 5; t < 240; t += 5) deepStrictEqual(tick('idle', t, { idle_with_work: 2 }).outcome, 'ongoing');
  deepStrictEqual(commitment('idle').map(row => [row.assignee, row.checkAt, row.doneWhen]),
    [['DSP', '2026-12-07T01:06:00.000Z', 'idle_with_work==0']]);
  deepStrictEqual(notices('idle'), []);
  tick('idle', 240, { idle_with_work: 2 });
  tick('idle', 245, { idle_with_work: 2 });
  deepStrictEqual(notices('idle').map(row => row.to), ['COS']);
  ok(notices('idle')[0]?.body.includes('What DSP missed'));
  tick('idle', 250, { idle_with_work: 0 });
  deepStrictEqual(commitment('idle').map(row => row.status), ['done']);

  const health = reviewHealth(21, 11, 600, policy);
  deepStrictEqual(tick('review', 0, { review_tick_health: health }).stage, 'review');
  deepStrictEqual(tick('review', 5, { review_tick_health: health }).outcome, 'ongoing');
  deepStrictEqual(commitment('review').map(row => [row.assignee, row.checkAt]), [['REVIEW-LOOP', '2026-12-07T01:06:00.000Z']]);
  deepStrictEqual(notices('review'), []);

  deepStrictEqual(tick('priority', 0, { idle_with_work: 2, lands_per_hour: 3 }).stage, 'supply');
  deepStrictEqual(commitment('priority').map(row => row.assignee), ['DSP']);
  tick('load', 0, { host_load_per_cpu: 1.6 }, ['night-fixture']);
  deepStrictEqual(rows<{ host: string; restorer: string; state: string }>(join(root, 'load', 'coord-homeostasis', 'prescriptions.jsonl'))
    .map(row => [row.host, row.restorer, row.state]), [['night-fixture', 'GUARDIAN', 'open']]);
  deepStrictEqual(read<{ hold: boolean }>(join(doctorHome(join(root, 'load')), 'delegation-hold.json')).hold, true);

  const drops = [18, 12, 9, 21, 17, 23, 5, 4].map((lands, index) => tick('drops', index * 5, { lands_per_hour: lands }));
  deepStrictEqual(drops.map(row => row.outcome), ['prescribed', 'ongoing', 'ongoing', 'ongoing', 'ongoing', 'ongoing', 'ongoing', 'ongoing']);
  deepStrictEqual(drops.at(-1)?.kpi.missed_kpi_drops, 0);

  const grades: string[] = [];
  const chosen = await choose(drops[0]!.selection.candidates, policy, async grade => {
    grades.push(grade);
    return null;
  });
  deepStrictEqual(grades, ['brain-high', 'brain-high', 'brain-base']);
  deepStrictEqual(chosen?.owner, 'TRAIN-MANAGER');
  return { stage: first.stage, review: 'review', droppedRows: drops.length, grades, missed: 0 };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'bottleneck-night-1207',
  title: 'Frontmost red stage, owner delivery, verification, and brain refusal',
  async run(ctx) {
    ctx.recorder.event('doctor.night', await exercise(ctx.universeRoot));
    return { ok: true };
  },
}];
