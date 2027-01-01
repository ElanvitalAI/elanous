import { defaultMemberLadderLevel, unionMember, type UnionMemberProgress } from '../../worker/union-member.js';
// CODE members use the fleet's remote door; assignment and autopsy remain owned by the captain.
import { startVerifyTests, type VerifyTestWorkspacePort } from './verify-test-workspace.js';
import { resourceFacts } from '../resource-facts/facts.js';
import { isSpotFact } from '../resource-facts/spot-fact.js';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { debug } from '../../debug/log.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { recordWorking } from './captain-working.js';
import { guardianCaptainRemote, liveCaptainRoom, type CaptainHostFilter } from './captain-readiness.js';
import { answeredProvider } from './union-relay.js';
import { validateCodeDeliverable, validateReportReceipts, type CodeGit } from '../../worker/code-deliverable.js';
import { gitAt } from '../../git-fs/smart-run.js';
import type { LiveOrganDeps, LiveElanEnd } from './live.js';
import { contractFromDocument } from '../goal-contract/index.js';
import type { FleetConductorPolicy } from '../fleet-conductor/index.js';
import { elanGoalContract, NO_RED_NAMED } from '../fleet-conductor/external-goal.js';
import { pickMemberHost } from './union-placement.js';
import { type BatchRemoteDispatch, type BatchRemoteRoom } from '../../worker/fleet-batch.js';
import { launchElsewhere } from '../../worker/launch-door.js';

export interface CaptainCodePorts {
  readonly verifyWorkspace?: VerifyTestWorkspacePort;
  code(template: string): boolean;
  source(): { branch: string; base: string };
  room(): BatchRemoteRoom;
  remote: BatchRemoteDispatch;
  localHost: string;
  /** Told the bodies per server each time one is placed or ends. */
  working?(bodies: ReadonlyMap<string, number>): void;
  git?: CodeGit;
  /** Take the member's branch from the server it worked on and put it on the remote. `why` = it did not get there; `unreached` = HQ could not read the server. */
  harvest?(host: string, branch: string, head: string, id: string): { why: string; unreached: boolean } | null;
  /** Take what a member committed before it ended without a slice, and put it on the remote. null = nothing the next body may start from. */
  left?(host: string, branch: string, id: string, base: string): string | null;
  sleep(ms: number): Promise<void>;
}

/** Reserve before awaiting readiness. A lost host stays excluded for this captain run; retry belongs to member autopsy. */
export function captainCodeStart(local: LiveOrganDeps['start'], p: CaptainCodePorts): LiveOrganDeps['start'] {
  const active = new Map<string, number>();
  const lost = new Set<string>();
  let source: ReturnType<CaptainCodePorts['source']> | undefined;
  return async req => {
    if (req.units.some(unit => unit.testArgv !== undefined)) return startVerifyTests(req, p.verifyWorkspace);
    if (!p.code(req.template)) return local(req);
    if (req.units.length !== 1) return { refused: 'A CODE slot must contain exactly one unit', permanent: true };
    try { source ??= p.source(); } catch (e) { return { refused: String(e), permanent: true }; }
    const unit = req.units[0]!;
    let member: ReturnType<typeof unionMember> | undefined;
    try {
      if (unit.verb) member = unionMember({ captain: req.organ, lease: req.lease, unit: unit.id,
        verb: unit.verb, ladderLevel: unit.ladderLevel ?? defaultMemberLadderLevel() });
    } catch (e) { return { refused: String(e), permanent: true }; }
    const room = p.room();
    const placement = pickMemberHost(room.slots, active, req.units[0], p.localHost, lost);
    if (placement.mode !== 'placed') return { refused: `${placement.reason} · ${room.skipped.join(' · ')}`, busy: true };
    const host = placement.host;
    const count = (by: number) => {
      active.set(host, (active.get(host) ?? 0) + by);
      // The note is for those who close idle servers. It never stops the work.
      try { p.working?.(active); } catch (e) { debug.log('union', 'working-record-failed', { host, error: String(e) }); }
    };
    count(1);
    const release = () => count(-1);
    const controller = new AbortController();
    try {
      if (!await p.remote.ready(host, controller.signal)) {
        release();
        return { refused: p.remote.notReadyReason?.(host) ?? `Remote host ${host} is unavailable`, busy: true };
      }
    } catch (e) { lost.add(host); release(); return { refused: String(e), busy: true }; }
    const id = randomUUID();
    const branch = `${source.branch}-unit-${id}`;
    const base = unit.base ?? source.base;
    const contract = contractFromDocument(req.goal);
    let settled = false, terminal = false;
    const report = (phase: UnionMemberProgress['phase']) => {
      if (!member || settled || terminal) return;
      terminal = ['done', 'failed', 'lost'].includes(phase);
      const event = { member: { ...member }, host, phase };
      debug.log('union', 'member-progress', event);
      try { req.onProgress?.(event); } catch { /* telemetry must not interrupt work */ }
    };
    report('started');
    const doneWhen = unit.doneWhen?.join('; ') || req.goal;
    const done = (async (): Promise<LiveElanEnd> => {
      try {
        const result = await p.remote.run(host, { id, goal: req.goal, member, base, ...(unit.start ? { start: unit.start } : {}), branch, verb: unit.verb, deliverable: unit.deliverable,
          contract: 'value' in contract ? contract.value : elanGoalContract(unit.id, doneWhen, {
            noEdge: NO_RED_NAMED, event: `The captain reads what unit ${unit.id} made on ${branch}: ${doneWhen}` }),
          ...(unit.body ? { body: unit.body } : {}), ...(unit.timeoutMin ? { timeoutMin: unit.timeoutMin } : {}), ...(unit.expectedRamMb !== undefined ? { expectedRamMb: unit.expectedRamMb } : {}), ...(unit.isolationTags ? { isolationTags: unit.isolationTags } : {}), brain: req.brain.model, files: req.units[0]!.files, indivisible: true }, controller.signal,
          () => { if (controller.signal.aborted || settled) return false; report('lease-renewed'); return true; },
          () => { if (!controller.signal.aborted) report('output'); }).catch(() => ({ state: 'lost' as const, detail: 'Remote transport failed' }));
        if (result.state === 'lost') {
          lost.add(host);
          report('lost');
          // Do not reclaim until the existing remote watchdog has fenced the old attempt.
          await p.sleep(p.remote.leaseMs);
          throw new Error('pod-vanished');
        }
        if (controller.signal.aborted) throw new Error('Union member cancelled');
        // The server turned the unit away before any work: another one gets it. A server that is only full stays in the room and is asked again later.
        const refusal = result.envelope.state === 'refused' && launchElsewhere(result.envelope.refusal) ? result.envelope.refusal : null;
        const turnedAway = refusal === null ? undefined : refusal === 'no-slot' || refusal === 'slot-timeout' ? 'later' as const : 'elsewhere' as const;
        if (turnedAway === 'elsewhere') lost.add(host);
        if (turnedAway) debug.log('union', 'member-turned-away', { host, unit: unit.id, refusal, why: result.envelope.summary });
        // A refused result still says which folders its worker could not remove.
        let refused: string | undefined;
        const reportMember = unit.deliverable === 'document' && ['research', 'verify', 'review'].includes(unit.verb ?? '');
        const text = typeof result.envelope.reply === 'string' ? result.envelope.reply.trim() : '';
        const memberReport = reportMember && text && !/^(unknown|undefined|null)$/i.test(text) ? { kind: 'REPORT' as const, text } : undefined;
        try {
          if (unit.verb && result.envelope.state === 'done') {
            if (!result.envelope.pid || !result.envelope.selectedBrain || ((unit.deliverable !== 'report' && unit.deliverable !== 'document') && !p.git)) {
              const missing = [unit.deliverable !== 'report' && unit.deliverable !== 'document' && !p.git && 'git port', !result.envelope.pid && 'worker pid',
                !result.envelope.selectedBrain && 'brain receipt (selectedBrain)'].filter(Boolean);
              throw new Error(`Missing remote CODE prerequisites: ${missing.join(', ')}`);
            }
            if (unit.deliverable !== 'report' && unit.deliverable !== 'document') {
              const made = result.envelope.code;
              // Only the branch this member was given is taken, at the head its receipt names. A server HQ could not read gets no other member; one whose slice HQ's own push refused does.
              const stranded = made?.branch === branch ? p.harvest?.(host, branch, made.head, id) : null;
              if (stranded) { if (stranded.unreached) lost.add(host); throw new Error(`the finished slice did not reach HQ from ${host}: ${stranded.why}`); }
              const code = validateCodeDeliverable(result.envelope.code, base, p.git!);
              if (code.branch !== branch) throw new Error('CODE branch does not match the assigned member branch');
            } else if (!memberReport) {
              validateReportReceipts(result.envelope.artifacts);
            }
          }
        } catch (error) { refused = error instanceof Error ? error.message : String(error); }
        const addRefusal = (why: string) => { refused = [refused, why].filter(Boolean).join(' · '); };
        const m = result.envelope.measurement;
        // The name of a body is not proof that it ran: the worker's own measurement says which one did.
        if (unit.body && m && m.driver !== unit.body) addRefusal(`Asked for a ${unit.body} body, ${host} ran ${m.driver}`);
        const gbHours = m && m.rss_mb !== null && Number.isFinite(m.rss_mb) && m.rss_mb >= 0 && Number.isFinite(m.minutes) && m.minutes >= 0
          ? m.rss_mb / 1024 * m.minutes / 60 : null;
        const billing = result.envelope.selectedBrain?.billing;
        // The receipt names the brain that worked. A body that answered without a name leaves nothing to write down.
        const worked = result.envelope.answeredBy?.at(-1);
        if (unit.verb && result.envelope.state === 'done' && !worked?.model) addRefusal(`The ${unit.body ?? 'member'} body did not say which model answered`);
        const payer = worked && answeredProvider(worked);
        if (worked?.model && !payer) addRefusal(`Nobody knows whose subscription ${worked.model} is`);
        report(refused || result.envelope.state !== 'done' ? 'failed' : 'done');
        return { member, ...(turnedAway ? { turnedAway } : {}), left: result.envelope.left?.length ?? 0, billing: billing === 'subscription' || billing === 'credit' ? billing : undefined, minutes: m && Number.isFinite(m.minutes) && m.minutes >= 0 ? m.minutes : null, gbHours, selectedBrain: worked ? worked.model ?? undefined : result.envelope.selectedBrain?.model, brainMeasured: !!worked?.model, memberBody: m?.driver, bodyKind: payer ?? result.envelope.selectedBrain?.provider ?? result.envelope.selectedBrain?.model.split(':')[0], code: result.envelope.code, report: memberReport, pid: result.envelope.pid, verdict: result.envelope.state === 'done' && !refused ? 'done' as const : 'failed' as const,
          reason: refused ?? result.envelope.summary, artifacts: result.envelope.artifacts ?? [] };
      } catch (e) { report('failed'); throw e; }
      finally { settled = true; release(); }
    })();
    // A body that died wrote no answer, so nobody had asked its server for the branch. A server HQ lost is not asked again.
    const made = (): string | null => lost.has(host) ? null : p.left?.(host, branch, id, base) ?? null;
    return { elan: id, host, branch, base, made, done, stop: reason => controller.abort(reason) };
  };
}

/** The fleet's own way to take a branch from a server, without the pull request: the union opens one for all its slices. */
export async function sliceToHq(cwd: string, policy?: FleetConductorPolicy): Promise<NonNullable<CaptainCodePorts['harvest']>> {
  const { liveShipToHq, loadFleetConductorPolicy } = await import('../fleet-conductor/graph-nodes.js');
  const conductor = policy ?? loadFleetConductorPolicy();
  return (host, branch, head, id) => {
    const ship = liveShipToHq({ host, branch, expectedHead: head, goalId: id, title: '', body: '', branchOnly: true }, conductor, cwd);
    return ship.ok ? null : { why: ship.detail, unreached: !!ship.unreached };
  };
}

/** The same way for a slice nobody finished. Its body never came to the check of its result, so HQ makes that check before the branch goes up. */
export async function sliceLeft(cwd: string, policy?: FleetConductorPolicy): Promise<NonNullable<CaptainCodePorts['left']>> {
  const { liveShipToHq, loadFleetConductorPolicy } = await import('../fleet-conductor/graph-nodes.js');
  const { remoteFrom, securityResultRefusal } = await import('../../worker/capsule-security-result.js');
  const conductor = policy ?? loadFleetConductorPolicy();
  let mainUrl: string | undefined;
  try { mainUrl = remoteFrom(cwd, execFileSync('git', ['remote', 'get-url', conductor.ship.remote], { cwd, encoding: 'utf8', timeout: 10_000 }).trim()); } catch { /* no main: count every change */ }
  return (host, branch, id, base) => {
    const ship = liveShipToHq({ host, branch, goalId: id, title: '', body: '', branchOnly: true,
      refuses: head => head === base ? 'nothing was committed' : securityResultRefusal(cwd, base, head, { commitOnly: true, mainUrl }) }, conductor, cwd);
    if (!ship.ok) debug.log('union', 'nothing-to-go-on-from', { host, branch, why: ship.detail });
    return ship.ok ? ship.head : null;
  };
}

export async function liveCaptainCodeStart(local: LiveOrganDeps['start'], cwd: string, host: string, spotsOnly = false, filter?: CaptainHostFilter): Promise<LiveOrganDeps['start']> {
  const { liveBatchRemote } = await import('../../worker/fleet-batch-remote.js');
  const { loadFleetBatchPolicy, loadBatchBodyKinds } = await import('../../worker/fleet-batch.js');
  const { lintAgentDir } = await import('../../loop-agent/v3/agent-yaml.js');
  const { elanTemplateDir } = await import('../../loop-agent/v5/elan-template-run.js');
  const { bodyNeedsCheckout, loadChildHarnessEngineSettings } = await import('../../worker/child-harness-graph.js');
  const { workerFleetPolicyPath } = await import('../../worker/fleet.js');
  const { withRemoteBatchRunRecord } = await import('../../worker/fleet-batch-run-record.js');
  const runId = randomUUID();
  const policy = loadFleetBatchPolicy();
  const settings = loadChildHarnessEngineSettings(workerFleetPolicyPath());
  const git = (...args: string[]) => {
    const out = gitAt(cwd)(args);
    if (out.status !== 0) throw new Error('Cannot resolve captain union source');
    return out.stdout.trim();
  };
  // Lazily open the remote transport: plain-folder/document organs need no git repository.
  let remote: BatchRemoteDispatch | undefined;
  const kinds = await loadBatchBodyKinds();
  const transport = () => { if (!remote) throw new Error('Captain source was not pinned'); return remote; };
  const room = () => {
    const view = liveCaptainRoom(host, policy, filter);
    if (!spotsOnly) return view;
    const spots = new Set(resourceFacts({ fresh: true }).hosts.filter(isSpotFact).map(f => f.host));
    return { ...view, slots: Object.fromEntries(Object.entries(view.slots).filter(([h]) => spots.has(h))) };
  };
  return captainCodeStart(local, {
    working: recordWorking(effectiveInstanceRoot(), runId),
    localHost: host, sleep: ms => Bun.sleep(ms), git: args => git(...args),
    code(template) {
      const lint = lintAgentDir(elanTemplateDir(template), {});
      return !!lint.compiled?.task && bodyNeedsCheckout(settings, lint.compiled.task.organs.deliverable ?? 'code');
    },
    source() {
      const branch = git('symbolic-ref', '--short', 'HEAD');
      const base = git('rev-parse', '--verify', `${branch}^{commit}`);
      remote = withRemoteBatchRunRecord(liveBatchRemote(git('remote', 'get-url', 'origin'), policy.goalTimeoutMin * 60_000, {},
        { repo: cwd, harvestAtHq: true, bodyKinds: kinds, implementBase: base, runId }), { runId, originHost: host });
      return { branch, base };
    },
    harvest: await sliceToHq(cwd),
    left: await sliceLeft(cwd),
    room,
    remote: { get leaseMs() { return transport().leaseMs; },
      ready: (...a) => guardianCaptainRemote(transport(), room).ready(...a),
      run: (...a) => transport().run(...a) },
  });
}
