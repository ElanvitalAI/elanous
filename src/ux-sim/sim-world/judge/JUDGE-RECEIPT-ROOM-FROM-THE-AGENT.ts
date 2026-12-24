import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export async function measure(root: string): Promise<string | null> {
  const [{ liveContext }, { wakeButler }, { liveDeskStore, loadJobKinds }, { lintAgentDir }, { withPolicies }, { DeskWorld, butlerWorld }, { signingCache }, { fleetFacts, publishFleetFacts, factsToken }, { makeInputFp }] = await Promise.all([
    import('../../../judge-butler/live.js'), import('../../../judge-butler/agent.js'), import('../../../kit/gate-desk/live.js'),
    import('../../../loop-agent/v3/agent-yaml.js'), import('../../../loop-agent/policy-context.js'), import('../supervisors/gate-desk.js'),
    import('../../../kit/pr-facts/sign-cache.js'), import('../../../kit/pr-facts/fleet.js'), import('../../../kit/pr-facts/envelope.js'),
  ]);
  const repo = resolve(import.meta.dir, '../../../..');
  const policies = lintAgentDir(join(repo, 'graphs/loop-agents/judge-butler'), { triggersDir: join(repo, 'graphs/triggers') }).compiled?.policies;
  const cap = policies?.desk_submit_per_tick, retry = policies?.e4_retry_min;
  if (!cap || !retry) return `The shipped policy is missing: expected positive desk and retry limits, observed ${cap} and ${retry}.`;
  const w = new DeskWorld(() => ({ mins: 3, end: 'done' }));
  const live = await liveContext(new Date(w.now));
  try {
    if (!live.ports.desk) return 'The agent has no live desk: expected a desk port, observed none.';
    const b = butlerWorld(w, cap + 2, join(root, 'memory'));
    const head = 'a'.repeat(40);
    const receiptPrs = Array.from({ length: cap + 2 }, (_, i) => 70000 + i);
    for (const pr of receiptPrs) b.cells.set(`ROOM-${pr}`, { id: `ROOM-${pr}`, title: `ROOM-${pr}`, status: 'yellow', evidence: `#${pr}` });
    const cells = [...b.cells.values()];
    const runFacts = new Map(b.facts);
    const all = [...runFacts.keys(), ...receiptPrs];
    const headOf = (pr: number) => runFacts.get(pr)?.landedHead ?? head;
    const sources = { merged: new Map(all.map(pr => [pr, headOf(pr)!])), landedHead: (pr: number) => headOf(pr), cacheDir: join(root, 'facts'), cells,
      prMeta: (pr: number) => ({ head: headOf(pr), files: ['src/x.ts'], title: `PR ${pr}`, body: `칸: ${runFacts.has(pr) ? `GD-${pr - 52000}` : `ROOM-${pr}`}`, headRef: 'fixture' }),
      receipt: (pr: number) => runFacts.get(pr)?.receipt ?? null, security: () => [] };
    const cache = signingCache(root, () => 'land', () => {}, { epoch: () => 'scene', inactiveRefreshTicks: 10 });
    for (const pr of all) {
      const h = headOf(pr)!; const input = { pr, head: h, old: null, policyHash: 'd'.repeat(64), build: 'b'.repeat(40), main: 'c'.repeat(40), factsToken: factsToken(cache, pr) };
      const facts = runFacts.get(pr) ?? { pr, merged: true, landedHead: h, receipt: null, files: ['src/x.ts'], securityFindings: [], binding: null };
      const envelope = { ...input, schema: 1 as const, kind: 'pr-facts' as const, inputFp: makeInputFp(input), host: 'scene', jobKey: `job-${pr}`, attempt: 1, reasons: ['facts job completed'], at: new Date(w.now).toISOString(), result: { ownChangeOk: true, ownScenes: [], diffScenes: [], signing: { facts: { ...facts, ledgerHead: h }, meta: sources.prMeta(pr) } } };
      if (!publishFleetFacts(cache, sources, envelope)) return `The facts job result was not stored: expected PR ${pr} published, observed refusal.`;
    }
    const store = liveDeskStore(root);
    const read = fleetFacts({ cache, sources, store, kinds: loadJobKinds(), build: 'b'.repeat(40), policyHash: 'd'.repeat(64), main: 'c'.repeat(40), version: '0.4.26', pending: () => {} });
    const facts = read(all);
    if (facts.size !== all.length) return `The collector missed facts job results: expected ${all.length} PRs, observed ${facts.size}.`;
    b.facts.clear(); for (const [pr, f] of facts) b.facts.set(pr, f);
    let refused: string | null = null;
    const port = live.ports.desk;
    const desk = { ...port, submit: (...args: Parameters<typeof port.submit>) => { if (args[0] === 'pregate-light' && refused === null) { refused = args[1].pr; throw Error('store busy'); } return port.submit(...args); } };
    const tick = () => withPolicies(policies, () => wakeButler({ view: b.view(), ports: b.ports(desk) }));
    const first = await tick();
    const jobs = () => store.list().filter(j => j.by === 'JUDGE-BUTLER');
    const count = (kind: string) => jobs().filter(j => j.kind === kind).length;
    const runCount = () => count('e4-evidence') + count('sim-scene');
    const runs = runCount(), receipts = count('pregate-light');
    if (!first.tick.desk) return 'The agent did not use its desk: expected a tick desk report, observed none.';
    if (runs !== cap) return `The run lane was not full: expected ${cap} requests, observed ${runs}.`;
    if (receipts !== cap - 1) return `The receipt lane did not get its own room: expected ${cap - 1} accepted requests after one refusal, observed ${receipts}.`;
    if (!refused || jobs().some(j => j.kind === 'pregate-light' && j.params.pr === refused)) return `The refused receipt was accepted: expected no job for ${refused}, observed ${JSON.stringify(jobs())}.`;
    const expectedPrs = receiptPrs.slice(0, cap).map(String).filter(pr => pr !== refused).sort();
    const accepted = jobs().filter(j => j.kind === 'pregate-light');
    const actualPrs = accepted.map(j => j.params.pr).sort();
    if (JSON.stringify(actualPrs) !== JSON.stringify(expectedPrs) || accepted.some(j => j.status !== 'queued' || j.params.head !== head || j.params.merged !== 'true')) return `The landed receipt requests were wrong: expected queued merged requests for ${JSON.stringify(expectedPrs)} at ${head}, observed ${JSON.stringify(accepted)}.`;
    w.now += retry * 60_000;
    await tick();
    const repeated = jobs().filter(j => j.kind === 'pregate-light' && j.params.pr === refused);
    if (repeated.length !== 1 || repeated[0]?.status !== 'queued') return `The refused receipt was not retried: expected one queued request for ${refused}, observed ${JSON.stringify(repeated)}.`;
    if (count('pregate-light') > receipts + cap || runCount() > runs + cap) return `A request lane exceeded its tick limit: expected at most ${cap} new requests per lane, observed ${JSON.stringify({ runs: runCount() - runs, receipts: count('pregate-light') - receipts })}.`;
    return null;
  } finally { live.close(); w.cleanup(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'JUDGE-RECEIPT-ROOM-FROM-THE-AGENT', title: 'A full agent tick still asks for landed receipts', async run(ctx) {
  const home = join(ctx.universeRoot, 'home'), root = join(home, '.elanous'); mkdirSync(root, { recursive: true });
  const script = `import { measure } from ${JSON.stringify(import.meta.url)}; try { console.log(JSON.stringify({ failure: await measure(process.env.ELANOUS_STATE_DIR) })); } catch(e) { console.log(JSON.stringify({ failure: 'The agent tick failed: expected a completed tick, observed ' + String(e) + '.' })); }`;
  const child = spawnSync(process.execPath, ['-e', script], { env: { ...process.env, HOME: home, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' }, encoding: 'utf8', timeout: 120000 });
  let failure: string | null; try { failure = JSON.parse(child.stdout.trim().split('\n').at(-1)!).failure; } catch { failure = `The test-universe tick did not start: expected a result, observed exit ${child.status} ${child.stderr.trim()}.`; }
  ctx.recorder.event('judge:receipt-room-from-agent', { failure }); return failure ? simWorldFailure(failure) : { ok: true };
} }];
