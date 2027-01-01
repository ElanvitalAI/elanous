import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { localGitLatestPath, type LocalGitLatestState } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { resolveCars, type LivePaths } from '../../../land-graph/train/live.js';
import { managerLedgerTick } from '../../../land-graph/train/manager-act.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { pickTrain, type QueueLine, type ServeDeps } from '../../../land-graph/train/queue.js';
import type { LandDeps, PrInfo } from '../../../land-graph/land-graph.js';
import { simCli } from '../../in-process-cli.js';
import { join, resolve } from 'node:path';
import { parseTrainSituations } from '../../../land-graph/train/adapt.js';
import { codeOf, superviseRefusals, type Row } from '../../../land-graph/train/refusals.js';
import { setHold, readHolds, holdVerdict } from '../../../land-graph/land-graph.js';
import { loadIncidentPolicy, reconcileIncidents, type Refusal } from '../../../land-graph/refusal-incident.js';
import { LandWorld, ORG_SPLIT } from '../../land-graph-world.js';
import { loadIncidentPolicy as loadWorldIncidentPolicy } from '../../../land-graph/lane-order.js';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const table = parseTrainSituations(readFileSync(join(root, 'graphs/land/train-situations.yaml'), 'utf8')).refusals!;
const now = Date.UTC(2026, 11, 24, 12);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-D59531EC-3785-1-REST-C1',
  title: 'Owner holds stay informational until cleared',
  async run(ctx) {
    const stateRoot = ctx.universeRoot, repo = join(stateRoot, 'repo');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q');
    git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'main', '--allow-empty');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const head = git('rev-parse', 'HEAD'), prs = [58257, 58258, 58259], stamp = Date.now();
    const snapshot: LocalGitLatestState = {
      v: 1, slug: null, repo, mainRef: 'refs/remotes/origin/main', mainSha: head, prRefPrefix: 'refs/remotes/origin/pr',
      prHeads: Object.fromEntries(prs.map(pr => [pr, head])), lastOkAt: stamp, lastTryAt: stamp, lastError: null,
      lastFailure: null, lastRecovery: null, refreshes: 1, failures: 0,
    };
    const snapshotPath = localGitLatestPath(stateRoot, { slug: null, cwd: repo });
    mkdirSync(dirname(snapshotPath), { recursive: true });
    writeFileSync(snapshotPath, JSON.stringify(snapshot));
    const paths: LivePaths = { seatState: stateRoot, stateRoot, repo, tools: repo, ledgerFile: join(stateRoot, 'train.jsonl'),
      landLock: join(stateRoot, 'land.lock'), predictorFile: join(stateRoot, 'predictor.json'), knowhowFile: join(stateRoot, 'knowhow.md') };
    const deps = ({ stateRoot, now: () => new Date(stamp),
      async prNow(number: number): Promise<PrInfo> { return { number, head, base: 'main', draft: false, state: 'OPEN', title: `Sim PR ${number}`, author: 'sim', files: [`src/sim/${number}.ts`] }; },
      receipt: () => ({ dir: join(stateRoot, 'green'), head, host: 'sim', focused: [], rawDir: stateRoot }),
      reviewHold: () => ({ admit: true, via: 'clear', why: 'Sim review cleared' }),
    } satisfies Pick<LandDeps, 'stateRoot' | 'now' | 'prNow' | 'receipt' | 'reviewHold'>) as unknown as LandDeps;
    for (const pr of prs) setHold(stateRoot, pr, 'Owner review', 'DIRECTOR');
    // Read the shipped policy with the production parser: a missing/broken pack must not pass as an empty allowlist.
    const incidentPolicy = loadIncidentPolicy(join(root, 'graphs/loop-agents/land-steward/policies.yaml'));
    if (!incidentPolicy || incidentPolicy.actionRequiredClasses.includes('held') || !incidentPolicy.actionRequiredClasses.includes('pregate-red')) return { ok: false, reason: 'land-steward action-required classes are wrong or unreadable', diff: JSON.stringify(incidentPolicy?.actionRequiredClasses ?? null) };
    // Exercise the actual incident entry point with a synthetic owner-held PR and a known actionable control.
    const refusal = (pr: number, cls: string): Refusal => ({ pr, head, cls, title: `Sim PR ${pr}`, fix: 'owner review', owner: { seat: 'DIRECTOR', basis: 'pr-body' }, coordinator: 'TC' });
    const notices: Array<{ kind: string; correlationId: string }> = [];
    const incident = reconcileIncidents({ stateRoot, policy: incidentPolicy, now: new Date(stamp), refusals: [refusal(prs[0]!, 'held'), refusal(58261, 'pregate-red')],
      openPrs: new Map([[prs[0]!, head], [58261, head]]), stillBlocked: new Set([prs[0]!, 58261]),
      post: (_to, _body, opts) => notices.push({ kind: opts.kind, correlationId: opts.correlationId }) });
    if (!incident.opened.includes('pr-58257-held') || !incident.opened.includes('pr-58261-pregate-red') || notices.filter(n => n.correlationId === 'pr-58257-held' && n.kind === 'event').length !== 1 || notices.some(n => n.correlationId === 'pr-58257-held' && n.kind === 'request') || notices.filter(n => n.correlationId === 'pr-58261-pregate-red' && n.kind === 'request').length !== 1) return { ok: false, reason: 'incident policy did not make held informational and pregate-red actionable', diff: JSON.stringify({ incident, notices }) };
    const mark = readHolds(stateRoot)['58257'];
    if (!mark || !holdVerdict(mark).block) return { ok: false, reason: 'owner hold did not block', diff: 'expected a blocking owner hold' };
    let queue: QueueLine[] = prs.map(pr => ({ pr, note: `p0 head=${head.slice(0, 12)}` }));
    const rows: Row[] = [];
    const serve: ServeDeps = {
      queue: { read: () => queue, take: taken => { queue = queue.filter(l => !taken.includes(l.pr)); }, requeue: () => {} },
      resolve: numbers => resolveCars(numbers, paths, deps, undefined, () => null),
      ledger: row => rows.push({ at: new Date(now - 1000).toISOString(), ...row }),
      runTrain: async () => { throw new Error('held PR must not board'); }, wait: async () => {},
    };
    const policy = parseLandTrainPolicy(readFileSync(join(root, 'graphs/policies/land-train.yaml'), 'utf8'));
    for (let i = 0; i < 8; i++) {
      const boarded = await pickTrain(serve, policy, new Set(), new Set(), () => {});
      if (boarded.length !== 0 || queue.length !== 3) return { ok: false, reason: 'held PR reached boarding or left the queue', diff: JSON.stringify(boarded) };
    }
    const intakeRows = rows.filter(row => row.event === 'train.intake-skip');
    if (intakeRows.length !== 8 || intakeRows.some(row => !Array.isArray(row.skipped) || row.skipped.length !== 3))
      return { ok: false, reason: 'real queue did not record all held skips', diff: JSON.stringify(rows) };
    const ledgerDir = join(stateRoot, 'land-graph'); mkdirSync(ledgerDir, { recursive: true });
    writeFileSync(join(ledgerDir, 'ledger.jsonl'), rows.map(row => JSON.stringify({ ...row, at: new Date(stamp).toISOString() })).join('\n') + '\n');
    const calls: string[] = [];
    const doors = { execute: async () => { calls.push('execute'); return 'receipt'; }, escalate: () => { calls.push('escalate'); return 'receipt'; } };
    await managerLedgerTick(stateRoot, new Date(stamp), doors);
    await managerLedgerTick(stateRoot, new Date(stamp), doors);
    if (calls.length !== 0 || prs.some(pr => !readHolds(stateRoot)[String(pr)]))
      return { ok: false, reason: 'manager acted on or cleared the owner hold', diff: JSON.stringify(calls) };
    const unhold = (actor: string) => simCli(['--test', stateRoot, '--config-dir', stateRoot, 'land', 'unhold', '58257'], {
      mode: 'spawn', stateRoot, allowPaths: [['land', 'unhold']], env: { ELANOUS_TRACK: actor },
    });
    const refused = await unhold('TRAIN-MANAGER');
    if (refused.exitCode === 0 || !readHolds(stateRoot)['58257']) return { ok: false, reason: 'manager cleared the owner hold', diff: refused.stdout + refused.stderr };
    const cleared = await unhold('DIRECTOR');
    if (cleared.exitCode !== 0 || readHolds(stateRoot)['58257']) return { ok: false, reason: 'owner clearance did not release the hold', diff: cleared.stdout + cleared.stderr };
    for (const [pr, owner] of [[58260, 'OP'], [58261, 'JUD']] as const) {
      setHold(stateRoot, pr, 'Owner clearance required', owner);
      const attempt = (actor: string) => simCli(['--test', stateRoot, '--config-dir', stateRoot, 'land', 'unhold', String(pr)], {
        mode: 'spawn', stateRoot, allowPaths: [['land', 'unhold']], env: { ELANOUS_TRACK: actor },
      });
      const attempts = await Promise.all([attempt('TRAIN-MANAGER'), attempt('TRAIN-MANAGER')]);
      if (attempts.some(r => r.exitCode === 0) || readHolds(stateRoot)[String(pr)]?.by !== owner)
        return { ok: false, reason: 'concurrent manager unhold bypassed owner clearance', diff: JSON.stringify({ owner, attempts }) };
      const released = await attempt(owner);
      if (released.exitCode !== 0 || readHolds(stateRoot)[String(pr)])
        return { ok: false, reason: 'owner could not clear own hold', diff: JSON.stringify({ owner, released }) };
    }
    const result = superviseRefusals({ rows, history: [], t: table, nowMs: now, accountable: 'TRAIN-MANAGER', upOf: () => 'COS' });
    ctx.recorder.event('owner-hold.supervision', { acts: result.acts, remedies: result.remedies });
    if (result.acts.length !== 0 || result.remedies.length !== 0) return { ok: false, reason: 'owner holds generated action-required work', diff: JSON.stringify({ acts: result.acts, remedies: result.remedies }) };
    const failedReview: Row[] = [{ at: new Date(now - 1000).toISOString(), event: 'train.intake-skip', skipped: Array.from({ length: 24 }, (_, i) => ({ pr: 60000 + i % 3, hold: { head: 'abc' }, reviewFail: true, why: 'review FAIL' })) }];
    const reviewResult = superviseRefusals({ rows: failedReview, history: [], t: table, nowMs: now, accountable: 'TRAIN-MANAGER', upOf: () => 'COS' });
    if (reviewResult.acts[0]?.code !== 'review-must-fix') return { ok: false, reason: 'review failure suppressed', diff: JSON.stringify(reviewResult.acts) };
    const heldReview: Row[] = [{ at: new Date(now - 1000).toISOString(), event: 'train.intake-skip', skipped: Array.from({ length: 24 }, (_, i) => ({ pr: 62000 + i % 3, hold: { head: 'abc' }, reviewFail: true, why: 'held: owner' })) }];
    const heldReviewResult = superviseRefusals({ rows: heldReview, history: [], t: table, nowMs: now, accountable: 'TRAIN-MANAGER', upOf: () => 'COS' });
    if (heldReviewResult.now.total !== 24 || heldReviewResult.acts[0]?.code !== 'review-must-fix') return { ok: false, reason: 'owner hold hid review failure', diff: JSON.stringify(heldReviewResult) };
    const unreadable: Row[] = [{ at: new Date(now - 1000).toISOString(), event: 'train.intake-skip', skipped: Array.from({ length: 24 }, (_, i) => ({ pr: 61000 + i % 3, hold: { head: 'abc' }, lane: 'unreadable', why: 'pr unreadable' })) }];
    const unreadableResult = superviseRefusals({ rows: unreadable, history: [], t: table, nowMs: now, accountable: 'TRAIN-MANAGER', upOf: () => 'COS' });
    if (unreadableResult.acts[0]?.code !== 'pr-unreadable') return { ok: false, reason: 'unreadable refusal suppressed', diff: JSON.stringify(unreadableResult.acts) };
    if (codeOf({ event: 'decision', action: 'hold', cls: 'held' }, table) !== null) return { ok: false, reason: 'existing held decision exclusion regressed', diff: 'expected null' };
    if (codeOf({ event: 'decision', action: 'wait', cls: 'review-fail' }, table)?.code !== 'review-fail') return { ok: false, reason: 'real refusal lost', diff: 'expected review-fail' };
    {
    const now = Date.parse('2026-12-06T01:00:00Z');
    const table = parseTrainSituations(readFileSync(join(process.cwd(), 'graphs/land/train-situations.yaml'), 'utf8')).refusals!;
    const skipped = Array.from({ length: 24 }, (_, i) => ({ pr: 100 + i % 4, why: 'held: owner imposed hold', hold: { head: 'abcdef' } }));
    const rows = [{ at: new Date(now - 1000).toISOString(), event: 'train.intake-skip', skipped }];
    const result = superviseRefusals({ rows, history: [], t: table, nowMs: now, accountable: 'TRAIN-MANAGER', upOf: () => 'COS' });
    ctx.recorder.event('owner-hold.supervision', { total: result.now.total, acts: result.acts, remedies: result.remedies });
    if (result.now.total !== 0 || result.acts.length !== 0 || result.remedies.length !== 0)
      return { ok: false, diff: `owner hold generated supervision: ${JSON.stringify(result.acts)}` };
    const realRefusals = [{ at: new Date(now - 1000).toISOString(), event: 'train.intake-skip', skipped: Array.from({ length: 24 }, (_, i) => ({ pr: 200 + i % 4, why: 'no same-head receipt', lane: 'receipt' })) }];
    const control = superviseRefusals({ rows: realRefusals, history: [], t: table, nowMs: now, accountable: 'TRAIN-MANAGER', upOf: () => 'COS' });
    if (control.now.total !== 24 || control.acts[0]?.act !== 'repair' || control.acts[0]?.to !== 'GATE-DESK')
      return { ok: false, diff: 'receipt refusals no longer trigger their repair' };
    const world = new LandWorld(ctx.seed, { incident: loadWorldIncidentPolicy() });
    world.dispose();
    world.stateRoot = join(ctx.universeRoot, `owner-hold-${ctx.engine}-${ctx.seed}`);
    mkdirSync(world.stateRoot, { recursive: true });
    world.orgPath = join(world.stateRoot, 'federation.yaml');
    world.setOrg(ORG_SPLIT);
    try {
      world.add({ number: 101 });
      setHold(world.stateRoot, 101, 'owner imposed hold', 'OP');
      await world.tick();
      world.clock += 121 * 60_000;
      await world.tick();
      appendFileSync(join(world.stateRoot, 'land-graph', 'train.jsonl'), JSON.stringify({ at: new Date(world.clock - 1000).toISOString(), event: 'train.intake-skip', skipped }) + '\n');
      const actions: string[] = [];
      const doors = { execute: async (task: { door: string }) => { actions.push(task.door); return 'receipt'; }, escalate: (_key: string, to: string) => { actions.push(to); return 'receipt'; } };
      await managerLedgerTick(world.stateRoot, new Date(world.clock), doors);
      await managerLedgerTick(world.stateRoot, new Date(world.clock), doors);
      if (actions.length !== 0) return { ok: false, diff: `manager acted on owner hold: ${JSON.stringify(actions)}` };
      if (world.posts.some(p => p.to === 'TRAIN-MANAGER' || p.opts?.kind === 'request'))
        return { ok: false, diff: `owner hold generated action or escalation: ${JSON.stringify(world.posts)}` };
      if (world.lastClass(101) !== 'held' || world.merges.size !== 0)
        return { ok: false, diff: 'owner hold did not block landing on repeated ticks' };
      const unhold = (pr: number, actor: string) => simCli(['--test', world.stateRoot, '--config-dir', world.stateRoot, 'land', 'unhold', String(pr)], {
        mode: 'spawn', stateRoot: world.stateRoot, allowPaths: [['land', 'unhold']], env: { ELANOUS_TRACK: actor },
      });
      setHold(world.stateRoot, 102, 'director hold', 'DIRECTOR');
      const refused = await unhold(102, 'OP');
      if (refused.exitCode === 0 || readHolds(world.stateRoot)['102']?.by !== 'DIRECTOR')
        return { ok: false, diff: 'non-owner unhold did not preserve the DIRECTOR hold' };
      const cleared = await unhold(102, 'DIRECTOR');
      if (cleared.exitCode !== 0 || readHolds(world.stateRoot)['102'])
        return { ok: false, diff: 'DIRECTOR could not clear the owner hold' };
      const opCleared = await unhold(101, 'OP');
      if (opCleared.exitCode !== 0 || readHolds(world.stateRoot)['101'])
        return { ok: false, diff: 'OP could not clear the owner hold' };
      await world.tick();
      if (world.merges.get(101) !== 1) return { ok: false, diff: 'cleared owner hold did not allow landing' };
      return { ok: true };
    } finally { world.dispose(); }
    }
  },
}];
