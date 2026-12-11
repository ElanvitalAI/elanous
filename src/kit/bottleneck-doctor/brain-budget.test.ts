// BD-BRAIN-BUDGET scene (OP 12-10 12:3x KST): 11:20–12:4x every bottleneck-doctor tick ended «timed out after 105000 ms» at brain —
// claude-acp refused under load, then an agy ACP turn hung past its 25 s ladder budget; three asks overran the 105 s recipe, the run
// failed, retried 3× per window on a supervisor-reserve slot, and the observe stamp kept re-dating an hour-old «ongoing · pregate_waiting».
// Now: the brain ends inside policy.brain_budget_ms, falls back to the ranked first candidate, and last-tick says «degraded: brain-failed».
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chooseWithin, type Candidate, type DoctorPolicy } from './index.js';
import { loadDoctor } from './live.js';
import { doctorHome } from './cycle.js';
import { runDoctorNode, stampTick } from './node.js';

const { policy } = loadDoctor();
const options: Candidate[] = [
  { stage: 'judge', metric: 'greens_per_hour', bound: 10, below: true, owner: 'JUDGE-BUTLER', action: 'a', cause_key: 'greens_per_hour', score: 0 },
  { stage: 'judge', metric: 'judge_queue_median_wait', bound: 15, below: false, owner: 'JUDGE-BUTLER', action: 'b', cause_key: 'judge_queue_median_wait', score: 0 },
] as Candidate[];
const hung = () => new Promise<string | null>(() => { /* an ACP turn that never answers */ });

test('the canonical policy caps the brain below the node recipe timeout (105 s)', () => {
  expect(policy.brain_budget_ms).toBeGreaterThan(0); // 출처: #45024 a declared budget
  expect(policy.brain_budget_ms!).toBeLessThan(105_000); // 출처: #45024 graphs/triggers/recipes.yaml bottleneck-doctor-node timeout_ms
});

test('a hung brain ends at the budget with the ranked first candidate and a brain-failed verdict', async () => {
  const t0 = Date.now();
  const chosen = await chooseWithin(options, { ...policy, brain_budget_ms: 300 } as DoctorPolicy, hung);
  expect(Date.now() - t0).toBeLessThan(1500); // 출처: #45024 300 ms budget ⊕ loaded-host slack
  expect(chosen).toMatchObject({ brain: 'brain-failed', candidate: { cause_key: 'greens_per_hour' } });
});

test('a brain that answers a supported cause is used as before', async () => {
  const chosen = await chooseWithin(options, policy, async () => 'judge_queue_median_wait');
  expect(chosen).toMatchObject({ brain: 'ok', candidate: { cause_key: 'judge_queue_median_wait' }, asks: 1 });
});

test('scene: the brain node returns ok (the run goes on to judge) and last-tick is honest — stale cause is flagged, not live', async () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-brain-budget-'));
  try {
    mkdirSync(doctorHome(root), { recursive: true });
    const tick = join(doctorHome(root), 'last-tick.json');
    writeFileSync(tick, JSON.stringify({ at: '2026-12-10T02:30:00.000Z', outcome: 'ongoing', cause: 'pregate_waiting' }));
    stampTick(root, Date.parse('2026-12-10T03:44:09.649Z'));
    expect(JSON.parse(readFileSync(tick, 'utf8'))).toMatchObject({
      at: '2026-12-10T03:44:09.649Z', outcome: 'unmeasured', cause: null, degraded: 'tick-incomplete', report_at: '2026-12-10T02:30:00.000Z',
      previous: { outcome: 'ongoing', cause: 'pregate_waiting' } });
    const facts = { at: Date.parse('2026-12-10T03:44:09.649Z'), metrics: {}, risk: {}, throughputAt: null, overloadedHosts: [] };
    const out = await runDoctorNode({
      nodeInput: { operation: 'brain' }, input: { vars: { stateRoot: root } },
      outputs: { observe: { facts } as never, rank: { result: { candidates: options } } },
    }, { observe: (() => { throw new Error('unused'); }) as never, brain: (() => hung()) as never },
    { ...loadDoctor(), policy: { ...policy, brain_budget_ms: 400 } });
    expect(out).toMatchObject({ outcome: 'ok', brain: 'brain-failed', candidate: { cause_key: 'greens_per_hour' } });
    expect(JSON.parse(readFileSync(tick, 'utf8'))).toMatchObject({ degraded: 'brain-failed', stage: 'brain' });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 10_000);
