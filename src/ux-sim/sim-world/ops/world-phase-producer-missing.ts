// Exercise graph:rail with real ops steps and the world-host rail handler. All host and shell effects stay in the sim.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { lastJsonObject, runGraph } from '../../../graph-runner/runner.js';
import { loadOpsWorkPolicy, readOpsHeader } from '../../../kit/ops-work/index.js';
import { readStepContext, runOpsStep } from '../../../kit/ops-work/step.js';
import { simCli } from '../../in-process-cli.js';
import { join } from 'node:path';
import { railLedgerRun, type RailLedgerCliDeps } from '../../../cli/rail-ledger-cli.js';
import { fedStatePath } from '../../../fed-state/ledger.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { runFedPhaseSet, type FedPhaseIo } from '../../../world-phase/phase-cli.js';
import { applyReleaseTrafficEvent } from '../../../../scripts/release-loop/traffic-transition.js';
import type { GraphContext } from '../../../../scripts/release-loop/node-verdict.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORLD-PHASE-PRODUCER-MISSING',
  title: 'graph:rail reports missing phase in install stderr, installs on dev-normal and refuses release windows',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const policyFile = join(stateRoot, 'resource-facts.json');
    const worldLedger = join(stateRoot, 'world.jsonl');
    const railDir = join(stateRoot, 'rail');
    const host = `sim-worker-${Math.floor(ctx.random() * 0x100000000).toString(16)}`;
    const sha = 'a'.repeat(40);
    const at = new Date('2026-12-15T03:00:00Z');
    writeFileSync(policyFile, '{}');
    writeFileSync(worldLedger, '');
    recordWorldEvents([{ event: 'world-actor', at: at.toISOString(), by: 'sim-guardian',
      actor: { id: `vm:${host}`, host, kind: 'vm', mode: 'owner', registered: true, meta: { roles: ['gate', 'test'], health: 'healthy', paid: true, paidApproved: true } } }], worldLedger);
    const installed: string[] = [];
    const errors: string[] = [];
    const deps: RailLedgerCliDeps = {
      stateRoot, host: 'sim-rail-controller', env: { ELANOUS_ACTOR: 'graph:rail' },
      out: () => {}, err: line => errors.push(line),
      readWorldFacts: () => resourceFacts({ policyFile, ledgerPath: worldLedger, now: at }),
      async installHost(call) { installed.push(call.host); return { ok: true, installedSha: call.sha }; },
      spawn() { throw new Error('the world-host rail invoked a shell wrapper'); },
    };
    const phaseLines: string[] = [];
    const phaseIo: FedPhaseIo = { out: l => { phaseLines.push(l); }, err: l => { phaseLines.push(l); }, env: { ...process.env, ELANOUS_ACTOR: 'sim-release' }, path: fedStatePath(stateRoot) };

    const graph = join(import.meta.dir, '../../../../graphs/ops/rail.yaml');
    const installNode = 'install';
    const runRail = () => runGraph(graph, { quiet: true, deps: {
      root: stateRoot, argFeedbackUniverse: 'test',
      async runBash(_body, opts) {
        const env = { ...process.env, ...opts.env, ELANOUS_ACTOR: 'OP' };
        const { ctx: step, doc } = readStepContext(env);
        const result = await runOpsStep(step, doc, {
          env, policy: loadOpsWorkPolicy(), header: readOpsHeader(doc).header, now: () => at,
          vars: { stateRoot, seatState: stateRoot, runtime: stateRoot }, raise: () => 'opened',
          async shell(body) {
            if (step.nodeId !== installNode) return { rc: 0, stdout: '', stderr: '', timedOut: false };
            if (!body.includes('eln rail run --world-hosts')) throw new Error('rail install lost its world-host binding');
            const rc = await railLedgerRun([], deps, { worldHosts: true, railDir, pin: sha });
            return { rc, stdout: '', stderr: errors.splice(0).join('\n'), timedOut: false };
          },
        });
        return { stdout: JSON.stringify(result), stderr: '', exitCode: 0 };
      },
    } });
    const missing = await runRail();
    const raw = missing.nodes.find(n => n.nodeId === installNode)?.output;
    const output = (lastJsonObject(raw) ?? raw) as Record<string, unknown> | undefined;
    const reason = String(output?.stderrTail);
    ctx.recorder.event('world-phase.missing', { status: missing.status, reason, installed: installed.length });
    if (missing.status !== 'failed' || output?.rc !== 78 || !reason.includes('world.phase fact missing')
      || !reason.includes('eln world-phase set') || !String(output?.why).includes('world.phase fact missing') || installed.length)
      return { ok: false, reason: 'missing-phase-output', diff: JSON.stringify(missing.nodes) };

    mkdirSync(join(stateRoot, 'fed-state'), { recursive: true });
    writeFileSync(fedStatePath(stateRoot), '{broken\n');
    const broken = await railLedgerRun([], deps, { worldHosts: true, railDir, pin: sha });
    const brokenWhy = errors.splice(0).join(' ');
    if (broken !== 78 || !brokenWhy.includes('world.phase fact missing') || !brokenWhy.includes('eln world-phase set') || installed.length)
      return { ok: false, reason: 'broken-phase', diff: JSON.stringify({ broken, brokenWhy }) };

    const set = await simCli(['world-phase', 'set', 'dev-normal'], {
      mode: 'spawn', stateRoot, configRoot: stateRoot, allowPaths: [['world-phase', 'set']],
    });
    const allowed = await runRail();
    const rows = readFileSync(join(stateRoot, 'ops-graphs', 'rail.jsonl'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line) as Record<string, unknown>);
    const install = rows.find(row => row.runId === allowed.runId && row.nodeId === installNode);
    ctx.recorder.event('world-phase.explicit', { status: allowed.status, install, hosts: [...installed] });
    if (set.exitCode !== 0 || allowed.status !== 'done' || install?.outcome !== 'ok' || install.rc !== 0
      || installed.splice(0).join() !== host)
      return { ok: false, reason: 'explicit-phase', diff: JSON.stringify({ stderr: set.stderr, status: allowed.status, install, errors }) };

    for (const phase of ['gate-window', 'publish']) {
      const setRc = runFedPhaseSet(phase, { source: 'sim-release' }, phaseIo);
      const rc = await railLedgerRun([], deps, { worldHosts: true, railDir, pin: 'b'.repeat(40) });
      const why = errors.splice(0).join(' ');
      ctx.recorder.event('world-phase.window', { phase, rc, why });
      if (setRc !== 0 || rc !== 78 || !why.includes(`world phase ${phase} does not allow rail installation`) || installed.length)
        return { ok: false, reason: 'phase-window', diff: JSON.stringify({ phase, rc, why }) };
    }
    const defaultRc = runFedPhaseSet(undefined, { default: true }, phaseIo);
    const restored = await railLedgerRun([], deps, { worldHosts: true, railDir, pin: 'c'.repeat(40) });
    return defaultRc === 0 && phaseLines.at(-1)?.includes('world.phase = dev-normal') && restored === 0 && installed.join() === host
      ? { ok: true } : { ok: false, reason: 'default-phase', diff: JSON.stringify({ phaseLines, restored, installed }) };
  },
}, {
  // PR2: the release graph's traffic events are the window producer — the real applyReleaseTrafficEvent writes gate-window at the
  // cut (rail refused by name), publish at npm publish, and default_phase after verify (the world host installs again).
  id: 'WORLD-PHASE-RELEASE-EVENTS',
  title: 'release traffic events → world.phase: cut → rail refused by phase name · verify-complete → rail installs again · replayed past events keep it open',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const policyFile = join(stateRoot, 'resource-facts.json');
    const worldLedger = join(stateRoot, 'world.jsonl');
    const railDir = join(stateRoot, 'rail');
    const trafficFile = join(stateRoot, 'traffic.json');
    const host = `sim-worker-${Math.floor(ctx.random() * 0x100000000).toString(16)}`;
    const at = new Date('2026-12-16T04:00:00Z');
    writeFileSync(policyFile, '{}');
    writeFileSync(worldLedger, '');
    writeFileSync(trafficFile, JSON.stringify({ global: 'yellow', seats: Object.fromEntries(['OP', 'TC', 'MK', 'UX'].map(seat => [seat, { perCycle: 8 }])) }));
    recordWorldEvents([{ event: 'world-actor', at: at.toISOString(), by: 'sim-guardian',
      actor: { id: `vm:${host}`, host, kind: 'vm', mode: 'owner', registered: true, meta: { roles: ['gate', 'test'], health: 'healthy', paid: true, paidApproved: true } } }], worldLedger);
    const installed: string[] = [];
    const errors: string[] = [];
    const deps: RailLedgerCliDeps = {
      stateRoot, host: 'sim-rail-controller', env: { ELANOUS_ACTOR: 'graph:rail' },
      out: () => {}, err: line => errors.push(line),
      readWorldFacts: () => resourceFacts({ policyFile, ledgerPath: worldLedger, now: at }),
      async installHost(call) { installed.push(call.host); return { ok: true, installedSha: call.sha }; },
      spawn() { throw new Error('the world-host rail invoked a shell wrapper'); },
    };
    const options = { trafficFile, worldPhase: { root: stateRoot }, log: () => {} };
    const context = (nodeId: string, outputs: GraphContext['outputs'] = {}): GraphContext => ({
      nodeId, runId: `sim-release-${host}`, startedAt: at.toISOString(), input: { version: '0.4.16', previousVersion: '0.4.15' }, outputs,
    });
    const published = { 'npm-publish': { outcome: 'ok' } } as unknown as GraphContext['outputs'];

    const cut = await applyReleaseTrafficEvent(context('traffic-cut-start'), 'cut-start', options);
    const cutRc = await railLedgerRun([], deps, { worldHosts: true, railDir, pin: 'c'.repeat(40) });
    const cutWhy = errors.splice(0).join(' | ');
    ctx.recorder.event('world-phase.release-cut', { phase: cut.worldPhase ?? '', rc: cutRc, why: cutWhy, installed: installed.length });

    const pub = await applyReleaseTrafficEvent(context('traffic-npm-published', published), 'npm-published', options);
    const verify = await applyReleaseTrafficEvent(context('traffic-verify-complete', published), 'verify-complete', options);
    const doneRc = await railLedgerRun([], deps, { worldHosts: true, railDir, pin: 'd'.repeat(40) });
    const doneHosts = installed.splice(0);
    ctx.recorder.event('world-phase.release-verified', { publish: pub.worldPhase ?? '', verify: verify.worldPhase ?? '', rc: doneRc, hosts: doneHosts });

    // r1: the graph resumes / retries and replays its past events (traffic «already-applied») — rail must stay open.
    const replayCut = await applyReleaseTrafficEvent(context('traffic-cut-start'), 'cut-start', options);
    const replayPub = await applyReleaseTrafficEvent(context('traffic-npm-published', published), 'npm-published', options);
    const replayRc = await railLedgerRun([], deps, { worldHosts: true, railDir, pin: 'e'.repeat(40) });
    const replayHosts = installed.splice(0);
    const replayWhy = errors.splice(0).join(' | ');
    ctx.recorder.event('world-phase.release-replayed', { cut: replayCut.reason ?? '', publish: replayPub.reason ?? '', rc: replayRc, hosts: replayHosts });

    // r1 delta ③: the next release's traffic file is gone — its cut still closes rail, its verify still reopens it.
    const next = (nodeId: string, outputs: GraphContext['outputs'] = {}): GraphContext => ({ ...context(nodeId, outputs),
      runId: `sim-release-next-${host}`, input: { version: '0.4.17', previousVersion: '0.4.16' } });
    const broken = { ...options, trafficFile: join(stateRoot, 'traffic-missing.json') };
    const cutError = await applyReleaseTrafficEvent(next('traffic-cut-start'), 'cut-start', broken).then(() => '', (e: unknown) => String(e));
    const brokenRc = await railLedgerRun([], deps, { worldHosts: true, railDir, pin: 'f'.repeat(40) });
    const brokenWhy = errors.splice(0).join(' | ');
    const verifyError = await applyReleaseTrafficEvent(next('traffic-verify-complete', published), 'verify-complete', broken).then(() => '', (e: unknown) => String(e));
    const reopenRc = await railLedgerRun([], deps, { worldHosts: true, railDir, pin: '1'.repeat(40) });
    const reopenHosts = installed.splice(0);
    ctx.recorder.event('world-phase.release-traffic-missing', { cutError, rc: brokenRc, why: brokenWhy, verifyError, reopenRc, hosts: reopenHosts });

    // r4 delta: a release is interrupted (failed → rail open) and resumed while its traffic file is unreadable — the resumed cut
    // still closes rail (unverified fails closed), whatever the run's earlier order.
    const third = (nodeId: string): GraphContext => ({ ...context(nodeId), runId: `sim-release-third-${host}`, input: { version: '0.4.18', previousVersion: '0.4.17' } });
    await applyReleaseTrafficEvent(third('traffic-cut-start'), 'cut-start', options);
    await applyReleaseTrafficEvent(third('traffic-failed-restore'), 'failed', options);
    const resumedError = await applyReleaseTrafficEvent(third('traffic-cut-start'), 'cut-start', broken).then(() => '', (e: unknown) => String(e));
    const resumedRc = await railLedgerRun([], deps, { worldHosts: true, railDir, pin: '2'.repeat(40) });
    const resumedWhy = errors.splice(0).join(' | ');
    ctx.recorder.event('world-phase.release-resumed-unverified', { resumedError, rc: resumedRc, why: resumedWhy, installed: installed.length });

    // r5 delta: a newer release cuts, then the interrupted run's failed arrives late with unreadable traffic — the newer window stays.
    const fourth = (nodeId: string): GraphContext => ({ ...context(nodeId), runId: `sim-release-fourth-${host}`, input: { version: '0.4.19', previousVersion: '0.4.18' } });
    await applyReleaseTrafficEvent(fourth('traffic-cut-start'), 'cut-start', options);
    // r6 delta: the stale run first replays its cut (unverified) over the newer closed window — it must not re-own it
    const staleCutError = await applyReleaseTrafficEvent(third('traffic-cut-start'), 'cut-start', broken).then(() => '', (e: unknown) => String(e));
    const lateError = await applyReleaseTrafficEvent(third('traffic-failed-restore'), 'failed', broken).then(() => '', (e: unknown) => String(e));
    const lateRc = await railLedgerRun([], deps, { worldHosts: true, railDir, pin: '3'.repeat(40) });
    const lateWhy = errors.splice(0).join(' | ');
    const lateInstalled = installed.length;
    ctx.recorder.event('world-phase.release-late-unverified-failed', { lateError, rc: lateRc, why: lateWhy, installed: lateInstalled });

    // r8 (the r7 mirror): a newer release cuts over the older run's closed window while traffic is unreadable (unverified) — by run
    // order it still takes the window, so the older run's late failed (unverified, or verified: traffic still names the older run)
    // cannot reopen rail during the newer cut. The newer run's own failed (traffic says another run is current) reopens it.
    const fifth = (nodeId: string): GraphContext => ({ ...context(nodeId), runId: `sim-release-fifth-${host}`, input: { version: '0.4.20', previousVersion: '0.4.19' } });
    const mirrorCutError = await applyReleaseTrafficEvent(fifth('traffic-cut-start'), 'cut-start', broken).then(() => '', (e: unknown) => String(e));
    const mirrorLateError = await applyReleaseTrafficEvent(fourth('traffic-failed-restore'), 'failed', broken).then(() => '', (e: unknown) => String(e));
    const mirrorLateVerified = await applyReleaseTrafficEvent(fourth('traffic-failed-restore'), 'failed', options);
    const mirrorRc = await railLedgerRun([], deps, { worldHosts: true, railDir, pin: '4'.repeat(40) });
    const mirrorWhy = errors.splice(0).join(' | ');
    const mirrorInstalled = installed.splice(0);
    const ownerFailed = await applyReleaseTrafficEvent(fifth('traffic-failed-restore'), 'failed', options);
    const ownerRc = await railLedgerRun([], deps, { worldHosts: true, railDir, pin: '5'.repeat(40) });
    const ownerHosts = installed.splice(0);
    ctx.recorder.event('world-phase.release-mirror-newer-unverified-cut', { mirrorCutError, mirrorLateError,
      lateVerified: mirrorLateVerified.worldPhase ?? '', rc: mirrorRc, why: mirrorWhy, installed: mirrorInstalled.length,
      ownerFailed: ownerFailed.worldPhase ?? '', ownerReason: ownerFailed.reason ?? '', ownerRc, ownerHosts });

    // r9 (r8 review — an ended window is not an owner): the newer 0.4.20 window has ended, then an older-version hotfix release
    // (0.4.16 · new run) cuts. Traffic ignores it (another run is current there) yet the release goes on, so with no live window
    // its cut takes the window: rail refused by phase name · its own verify (traffic ignores that too) reopens rail.
    const hotfix = (nodeId: string, outputs: GraphContext['outputs'] = {}): GraphContext => ({ ...context(nodeId, outputs),
      runId: `sim-release-hotfix-${host}`, startedAt: '2026-12-16T09:00:00.000Z' });
    const hotfixCut = await applyReleaseTrafficEvent(hotfix('traffic-cut-start'), 'cut-start', options);
    const hotfixRc = await railLedgerRun([], deps, { worldHosts: true, railDir, pin: '6'.repeat(40) });
    const hotfixWhy = errors.splice(0).join(' | ');
    const hotfixInstalled = installed.splice(0);
    const hotfixVerify = await applyReleaseTrafficEvent(hotfix('traffic-verify-complete', published), 'verify-complete', options);
    const hotfixDoneRc = await railLedgerRun([], deps, { worldHosts: true, railDir, pin: '7'.repeat(40) });
    const hotfixHosts = installed.splice(0);
    ctx.recorder.event('world-phase.release-hotfix-after-ended-window', { cut: hotfixCut.worldPhase ?? '', cutReason: hotfixCut.reason ?? '',
      rc: hotfixRc, why: hotfixWhy, installed: hotfixInstalled.length, verify: hotfixVerify.worldPhase ?? '', doneRc: hotfixDoneRc, hosts: hotfixHosts });

    const ok = cut.worldPhase === 'gate-window' && cutRc === 78 && cutWhy.includes('world phase gate-window does not allow rail installation')
      && cutWhy.includes('graph:release-loop') && pub.worldPhase === 'publish' && verify.worldPhase === 'dev-normal'
      && doneRc === 0 && doneHosts.length === 1 && doneHosts[0] === host
      && replayCut.reason === 'already-applied' && replayCut.worldPhase === undefined && replayPub.reason === 'already-applied'
      && replayPub.worldPhase === undefined && replayRc === 0 && replayHosts.length === 1 && replayHosts[0] === host
      && cutError.includes('traffic file does not exist') && brokenRc === 78 && brokenWhy.includes('world phase gate-window')
      && verifyError.includes('traffic file does not exist') && reopenRc === 0 && reopenHosts.length === 1
      && resumedError.includes('traffic file does not exist') && resumedRc === 78 && resumedWhy.includes('world phase gate-window')
      && staleCutError.includes('traffic file does not exist') && lateError.includes('traffic file does not exist') && lateRc === 78 && lateWhy.includes('world phase gate-window') && lateInstalled === 0
      && mirrorCutError.includes('traffic file does not exist') && mirrorLateError.includes('traffic file does not exist')
      && mirrorLateVerified.applied && mirrorLateVerified.worldPhase === undefined && mirrorRc === 78 && mirrorWhy.includes('world phase gate-window')
      && mirrorInstalled.length === 0 && ownerFailed.reason === 'different-run-is-current' && ownerFailed.worldPhase === 'dev-normal'
      && ownerRc === 0 && ownerHosts.length === 1 && ownerHosts[0] === host
      && hotfixCut.reason === 'different-run-is-current' && hotfixCut.worldPhase === 'gate-window' && hotfixRc === 78
      && hotfixWhy.includes('world phase gate-window') && hotfixInstalled.length === 0
      && hotfixVerify.worldPhase === 'dev-normal' && hotfixDoneRc === 0 && hotfixHosts.length === 1 && hotfixHosts[0] === host && installed.length === 0;
    return ok ? { ok: true } : { ok: false, reason: 'world-phase-release-events', diff: JSON.stringify({ cut, cutRc, cutWhy, pub, verify, doneRc, doneHosts, replayCut, replayPub, replayRc, replayHosts, replayWhy, cutError, brokenRc, brokenWhy, verifyError, reopenRc, reopenHosts, resumedError, resumedRc, resumedWhy, lateError, lateRc, lateWhy, mirrorCutError, mirrorLateError, mirrorLateVerified, mirrorRc, mirrorWhy, mirrorInstalled, ownerFailed, ownerRc, ownerHosts, hotfixCut, hotfixRc, hotfixWhy, hotfixInstalled, hotfixVerify, hotfixDoneRc, hotfixHosts }) };
  },
}];
