// DR-MOVE-AS-GRAPH — handback graph edge scenes (대표 12-13 22:4x «시뮬 엣지 시나리오 다 검토»).
// Every scene drives graphs/hq/move-handback.yaml through runGraph with the fake two-host world.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import { classifyHandbackFailure, HQ_HANDBACK_GRAPH_PATH, missingHomeItems, missingMail, planJobReconcile, runHqHandbackGraph } from './move-handback.js';
import { fakeHandbackWorld, type FakeKnobs } from './move-handback.sim.js';

const temps: string[] = [];
afterEach(() => { while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true }); });
const root = () => { const d = mkdtempSync(join(tmpdir(), 'hq-handback-')); temps.push(d); return d; };

async function scene(knobs: FakeKnobs, dryRun = false) {
  const world = fakeHandbackWorld(knobs);
  const runsRoot = root();
  const result = await runHqHandbackGraph({ input: world.input, ports: world.ports, runsRoot, dryRun });
  return { world, result, runsRoot };
}
const ids = (r: { receipts: readonly { nodeId: string }[] }) => r.receipts.map((x) => x.nodeId);

describe('hq move-handback graph', () => {
  test('graph parses, uses observe · gate · hitl · decision · judge kinds, every handler is wired', () => {
    const parsed = parseGraphTemplateYaml(readFileSync(HQ_HANDBACK_GRAPH_PATH, 'utf8'), HQ_HANDBACK_GRAPH_PATH);
    expect(parsed.errors).toEqual([]);
    const kinds = new Set(parsed.template!.nodes.map((n) => n.kind));
    for (const k of ['observe', 'gate', 'hitl', 'decision', 'judge']) expect(kinds.has(k)).toBe(true);
  });

  test('GREEN path: lease returns, one poller, flow V, mail loss 0, VMs stopped, receipt per node', async () => {
    const { world, result } = await scene({});
    expect(result.terminal).toBe('done');
    expect(result.ok).toBe(true);
    expect(world.state.holder).toBe('sim-primary');
    expect(world.state.pollers).toEqual({ 'sim-cloud': 0, 'sim-primary': 1 });
    expect(world.state.upstream).toBe('sim-primary');
    expect(world.state.vmsRunning).toBe(false);
    expect(world.state.jobsDouble).toBe(0);
    expect(ids(result)).toEqual(['r0-observe', 'r0-preflight', 'r0-crown-card', 'r1-final-sync', 'r2-handback', 'r3-services', 'r3-entry',
      'v-work-flow', 'r4-train', 'r4-cleanup', 'r4-jobs', 'r4-mail-check', 'r5-standby-keep', 'r5-stop-vms']);
    // 6 duplicates cancelled · 4 PRs re-submitted with their newest head only
    expect(world.state.jobs['sim-primary']!.filter((j) => j.status === 'cancelled').length).toBe(6);
    expect(world.state.jobs['sim-primary']!.filter((j) => j.key.startsWith('requeued-')).map((j) => j.params?.head).sort()).toEqual(['new0', 'new1', 'new2', 'new3']);
    const ledger = readFileSync(result.ledgerPath, 'utf8').trim().split('\n');
    expect(ledger.length).toBe(result.receipts.length);
  });

  test('dry-run reads facts and changes nothing', async () => {
    const { world, result } = await scene({}, true);
    expect(result.terminal).toBe('done');
    expect(world.state.holder).toBe('sim-cloud');
    expect(world.state.calls).not.toContain('handbackApply');
    expect(world.state.calls).not.toContain('crownRaise');
    expect(world.state.vmsRunning).toBe(true);
  });

  test('handback ⑤b not-found → autopsy → proven manual order', async () => {
    const { world, result } = await scene({ step5bNotFound: true });
    expect(result.terminal).toBe('done');
    expect(world.state.calls).toContain('manualHandback');
    expect(world.state.holder).toBe('sim-primary');
    expect(result.receipts.find((r) => r.nodeId === 'autopsy')?.measurement).toContain('manual-handback');
  });

  test('wrong handback direction (hqcfg / ~/.elanous) is refused before anything moves', async () => {
    const { world, result } = await scene({ wrongDirection: true });
    expect(result.terminal).toBe('stayed');
    expect(world.state.holder).toBe('sim-cloud');
    expect(world.state.calls).not.toContain('handbackApply');
  });

  test('two telegram pollers → stale poller stopped, single poller verified', async () => {
    const { world, result } = await scene({ stalePollerOnFrom: true });
    expect(result.terminal).toBe('done');
    expect(world.state.pollers).toEqual({ 'sim-cloud': 0, 'sim-primary': 1 });
  });

  test('primary nexus port conflict → autopsy → retry services once', async () => {
    const { world, result } = await scene({ portConflictOnce: true });
    expect(result.terminal).toBe('done');
    expect(world.state.calls.filter((c) => c === 'startServices').length).toBe(2);
  });

  test('primary nexus never starts → back to cloud (HQ keeps working there)', async () => {
    const { world, result } = await scene({ primaryServicesDead: true });
    expect(result.terminal).toBe('failed');
    expect(world.state.holder).toBe('sim-cloud');
    expect(world.state.pollers['sim-cloud']).toBe(1);
  });

  test('mail written on the primary during the gap and dropped by sync → replayed, loss 0', async () => {
    const { world, result } = await scene({ returnSyncDropsGapMail: true });
    expect(result.terminal).toBe('done');
    expect(world.state.calls).toContain('mailReplay');
    const prints = new Set(world.state.mail['sim-primary']!.map((m) => m.print));
    for (let i = 0; i < 9; i++) expect(prints.has(`primary-gap-${i}`)).toBe(true);
  });

  test('duplicate gate jobs not cancelled → hold (no double execution)', async () => {
    const { result } = await scene({ dupJobsStuck: true });
    expect(result.terminal).toBe('held');
  });

  test('job kinds no literal list knows (pregate-light · sim-scene · e4-evidence) still reconcile', async () => {
    const { world, result } = await scene({ unknownJobKinds: true });
    expect(result.terminal).toBe('done');
    expect(world.state.jobsDouble).toBe(0);
    expect(world.state.jobs['sim-primary']!.filter((j) => j.key.startsWith('requeued-')).length).toBe(4);
  });

  test('cloud queue re-submission refused once → retry, nothing lost', async () => {
    const { world, result } = await scene({ requeueFailOnce: true });
    expect(result.terminal).toBe('done');
    expect(world.state.calls.filter((c) => c === 'submitJobs').length).toBe(2);
    expect(world.state.jobs['sim-primary']!.filter((j) => j.key.startsWith('requeued-')).length).toBe(4);
  });

  test('jobs only their owner may re-submit (version-scoped sim-scene) count as owner-resubmits, not loss', async () => {
    const { result } = await scene({ ownerOnlyJobs: true });
    expect(result.terminal).toBe('done');
    expect(result.receipts.find((r) => r.nodeId === 'r4-jobs')?.measurement).toContain('owner-resubmits 2');
  });

  test('ledger merge conflict → retry sync once', async () => {
    const { world, result } = await scene({ syncConflictOnce: true });
    expect(result.terminal).toBe('done');
    expect(world.state.calls.filter((c) => c === 'finalSync').length).toBe(2);
  });

  test('review 0 (fake LLM universe · node18) → V retry → hold for a person, lease stays on primary', async () => {
    const { world, result } = await scene({ reviewFakeLlm: true });
    expect(result.terminal).toBe('held');
    expect(world.state.calls.filter((c) => c === 'workFlow').length).toBeGreaterThan(2);
    expect(result.receipts.filter((r) => r.nodeId === 'v-decide').map((r) => r.measurement.split('→ ')[1])).toEqual(['retry', 'hold']);
  });

  test('two trains → hold', async () => {
    const { result } = await scene({ dualTrain: true });
    expect(result.terminal).toBe('held');
    expect(result.receipts.find((r) => r.nodeId === 'r4-train')?.code).toBe('dual-train');
  });

  test('entry point retarget fails once → retry', async () => {
    const { world, result } = await scene({ entryFailOnce: true });
    expect(result.terminal).toBe('done');
    expect(world.state.upstream).toBe('sim-primary');
  });

  test('lease CAS race → re-read and retry handback', async () => {
    const { world, result } = await scene({ leaseRace: true });
    expect(result.terminal).toBe('done');
    expect(world.state.calls.filter((c) => c === 'handbackApply').length).toBe(2);
  });

  test('home items missing on the primary (12-13 15-item loss) → stays on cloud', async () => {
    const { world, result } = await scene({ homeItemsMissing: ['backup-key', 'acp-token'] });
    expect(result.terminal).toBe('stayed');
    expect(result.receipts.find((r) => r.nodeId === 'r0-preflight')?.measurement).toContain('acp-token,backup-key');
    expect(world.state.holder).toBe('sim-cloud');
  });

  test('MOVE-HANDBACK-PREFLIGHT: host-specific host-local.list on the cloud only is not «missing» (1214e)', async () => {
    const { result } = await scene({ cloudHomeExtra: ['host-local.list'] });
    expect(result.terminal).toBe('done');
  });

  test('MOVE-HANDBACK-PREFLIGHT: cloud tail aged by the service window (85 m after 6 h of cloud service) → return proceeds · one backup after', async () => {
    const { world, result } = await scene({ tailAgeMin: 85, gapStartAgoMin: 360 });
    expect(result.terminal).toBe('done');
    expect(world.state.calls).toContain('backupOnce');
    expect(result.receipts.find((r) => r.nodeId === 'r4-cleanup')?.measurement).toContain('backup-once=ok');
  });

  test('MOVE-HANDBACK-PREFLIGHT: tail older than base + service window → stays on cloud', async () => {
    const { world, result } = await scene({ tailAgeMin: 85, gapStartAgoMin: 10 });
    expect(result.terminal).toBe('stayed');
    expect(result.receipts.find((r) => r.nodeId === 'r0-preflight')?.measurement).toContain('85m > 45m + ');
    expect(world.state.holder).toBe('sim-cloud');
  });

  test('primary services would run in the test universe (fake LLM) → stays before anything moves', async () => {
    const { world, result } = await scene({ fakeUniverse: true });
    expect(result.terminal).toBe('stayed');
    expect(result.receipts.find((r) => r.nodeId === 'r0-preflight')?.measurement).toContain('test-fake-llm');
    expect(world.state.calls).not.toContain('handbackApply');
  });

  test('crown says no / timeout → stays', async () => {
    expect((await scene({ crown: 'no' })).result.terminal).toBe('stayed');
    expect((await scene({ crown: 'timeout' })).result.terminal).toBe('stayed');
  });

  test('crash in the middle → held → resume from the node, finished effects not repeated', async () => {
    const world = fakeHandbackWorld({ crashAt: 'entryRetarget' });
    const runsRoot = root();
    const first = await runHqHandbackGraph({ input: world.input, ports: world.ports, runsRoot, dryRun: false });
    expect(first.terminal).toBe('held');
    expect(world.state.holder).toBe('sim-primary');
    const before = world.state.calls.filter((c) => c === 'handbackApply').length;
    const resumed = await runHqHandbackGraph({ input: world.input, ports: world.ports, runsRoot, dryRun: false,
      resumeRunId: first.runId, fromNodeId: 'r3-entry' });
    expect(resumed.terminal).toBe('done');
    expect(world.state.calls.filter((c) => c === 'handbackApply').length).toBe(before);
    expect(world.state.upstream).toBe('sim-primary');
    expect(world.state.calls).toContain('mailAfter');
  });

  test('transfer done but its output unreadable → hold → resume at r2 passes without a second transfer', async () => {
    const world = fakeHandbackWorld({ crashAt: 'entryRetarget' });
    const realApply = world.ports.handbackApply;
    world.ports.handbackApply = async (i) => { await realApply(i); return { ok: false, failedStep: 'cli', measurement: 'unparsable output' }; };
    const runsRoot = root();
    const first = await runHqHandbackGraph({ input: world.input, ports: world.ports, runsRoot, dryRun: false });
    expect(first.terminal).toBe('held');
    expect(world.state.holder).toBe('sim-primary');
    const resumed = await runHqHandbackGraph({ input: world.input, ports: world.ports, runsRoot, dryRun: false, resumeRunId: first.runId, fromNodeId: 'r2-handback' });
    expect(world.state.calls.filter((c) => c === 'handbackApply').length).toBe(1);
    expect(resumed.receipts.find((r) => r.nodeId === 'r2-handback')?.measurement).toContain('already handed back');
  });

  test('pure judgements', () => {
    expect(missingHomeItems({ from: ['a', 'b', 'c', 'config.json.bak-dr-1213-w1cap'], to: ['a'] }, ['c', '*.bak-*'])).toEqual(['b']);
    expect(missingMail({ fromMail: [{ id: 1, print: 'x' }], toGapMail: [{ id: 2, print: 'y' }] }, [{ id: 9, print: 'x' }])).toEqual([{ id: 2, print: 'y' }]);
    const plan = planJobReconcile(
      [{ key: 'a', kind: 'k', by: 'x', status: 'done', params: { pr: '1', head: 'h' } }, { key: 'b', kind: 'k', by: 'x', status: 'queued', params: { pr: '2', head: 'h' } }],
      [{ key: 'c', kind: 'k', by: 'x', status: 'queued', params: { pr: '1', head: 'h' }, submittedAt: '2026-12-13T10:00:00Z' },
        { key: 'd', kind: 'k', by: 'x', status: 'queued', params: { pr: '2', head: 'h' }, submittedAt: '2026-12-13T10:00:00Z' }], '2026-12-13T09:33:00Z');
    expect(plan.cancel.map((j) => j.key)).toEqual(['c']);
    expect(plan.requeue).toEqual([]);
    // a sig that ran on the cloud and is queued there again is cancelled on the primary and never re-queued (no churn)
    const churn = planJobReconcile(
      [{ key: 'r', kind: 'k', by: 'x', status: 'done', params: { pr: '3', head: 'h' } }, { key: 'q', kind: 'k', by: 'x', status: 'queued', params: { pr: '3', head: 'h' }, submittedAt: '2026-12-13T11:00:00Z' }],
      [{ key: 'm', kind: 'k', by: 'x', status: 'queued', params: { pr: '3', head: 'h' }, submittedAt: '2026-12-13T12:00:00Z' }], '2026-12-13T09:33:00Z');
    expect(churn.cancel.map((j) => j.key)).toEqual(['m']);
    expect(churn.requeue).toEqual([]);
    const io = { from: 'c', to: 'p' };
    expect(classifyHandbackFailure({ nodeId: 'r2-handback', code: 'return-sync', measurement: '', visit: 1 }, null, io)).toBe('back-to-cloud');
    expect(classifyHandbackFailure({ nodeId: 'r2-handback', code: 'direction', measurement: '', visit: 1 }, 'c', io)).toBe('stay');
  });
});
