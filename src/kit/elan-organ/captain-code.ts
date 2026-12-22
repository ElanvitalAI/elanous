// CODE members use the fleet's remote door; assignment and autopsy remain owned by the captain.
import { startVerifyTests, type VerifyTestWorkspacePort } from './verify-test-workspace.js';
import { resourceFacts } from '../resource-facts/facts.js';
import { isSpotFact } from '../resource-facts/spot-fact.js';
import { randomUUID } from 'node:crypto';
import { guardianCaptainRemote, liveCaptainRoom, type CaptainHostFilter } from './captain-readiness.js';
import { answeredProvider } from './union-relay.js';
import { validateCodeDeliverable, type CodeGit } from '../../worker/code-deliverable.js';
import { gitAt } from '../../git-fs/smart-run.js';
import type { LiveOrganDeps, LiveElanEnd } from './live.js';
import { contractFromDocument } from '../goal-contract/index.js';
import { elanGoalContract } from '../fleet-conductor/external-goal.js';
import { placeRemoteBatch, type BatchRemoteDispatch, type BatchRemoteRoom } from '../../worker/fleet-batch.js';

export interface CaptainCodePorts {
  readonly verifyWorkspace?: VerifyTestWorkspacePort;
  code(template: string): boolean;
  source(): { branch: string; base: string };
  room(): BatchRemoteRoom;
  remote: BatchRemoteDispatch;
  localHost: string;
  git?: CodeGit;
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
    const room = p.room();
    const byHost = Object.fromEntries(Object.entries(room.slots).filter(([h, n]) => !lost.has(h) && !req.units[0]?.avoidHosts?.includes(h) && n > (active.get(h) ?? 0))
      .map(([h, n]) => [h, { idle: n - (active.get(h) ?? 0), working: active.get(h) ?? 0 }]));
    const placement = placeRemoteBatch(p.localHost, p.localHost, byHost);
    if (placement.mode !== 'placed') return { refused: `${placement.reason} · ${room.skipped.join(' · ')}`, busy: true };
    const host = placement.host;
    active.set(host, (active.get(host) ?? 0) + 1);
    const release = () => active.set(host, active.get(host)! - 1);
    const controller = new AbortController();
    try {
      if (!await p.remote.ready(host, controller.signal)) {
        release();
        return { refused: p.remote.notReadyReason?.(host) ?? `Remote host ${host} is unavailable`, busy: true };
      }
    } catch (e) { lost.add(host); release(); return { refused: String(e), busy: true }; }
    const id = randomUUID();
    const branch = `${source.branch}-unit-${id}`;
    const unit = req.units[0]!;
    const base = unit.base ?? source.base;
    const contract = contractFromDocument(req.goal);
    const done = (async (): Promise<LiveElanEnd> => {
      try {
        const result = await p.remote.run(host, { id, goal: req.goal, base, branch, verb: unit.verb, deliverable: unit.deliverable,
          contract: 'value' in contract ? contract.value : elanGoalContract(req.units[0]!.id, req.units[0]!.doneWhen?.join('; ') || req.goal),
          ...(unit.body ? { body: unit.body } : {}), ...(unit.timeoutMin ? { timeoutMin: unit.timeoutMin } : {}), brain: req.brain.model, files: req.units[0]!.files, indivisible: true }, controller.signal).catch(() => ({ state: 'lost' as const, detail: 'Remote transport failed' }));
        if (result.state === 'lost') {
          lost.add(host);
          // Do not reclaim until the existing remote watchdog has fenced the old attempt.
          await p.sleep(p.remote.leaseMs);
          throw new Error('pod-vanished');
        }
        // A refused result still says which folders its worker could not remove.
        let refused: string | undefined;
        try {
          if (unit.verb && result.envelope.state === 'done') {
            if (!p.git || !result.envelope.pid || !result.envelope.selectedBrain) {
              const missing = [!p.git && 'git port', !result.envelope.pid && 'worker pid',
                !result.envelope.selectedBrain && 'brain receipt (selectedBrain)'].filter(Boolean);
              throw new Error(`Missing remote CODE prerequisites: ${missing.join(', ')}`);
            }
            const code = validateCodeDeliverable(result.envelope.code, base, p.git);
            if (code.branch !== branch) throw new Error('CODE branch does not match the assigned member branch');
          }
        } catch (error) { refused = error instanceof Error ? error.message : String(error); }
        const m = result.envelope.measurement;
        // The name of a body is not proof that it ran: the worker's own measurement says which one did.
        if (unit.body && m && m.driver !== unit.body) refused = `Asked for a ${unit.body} body, ${host} ran ${m.driver}`;
        const gbHours = m && m.rss_mb !== null && Number.isFinite(m.rss_mb) && m.rss_mb >= 0 && Number.isFinite(m.minutes) && m.minutes >= 0
          ? m.rss_mb / 1024 * m.minutes / 60 : null;
        const billing = result.envelope.selectedBrain?.billing;
        // The receipt names the brain that worked. A body that answered without a name leaves nothing to write down.
        const worked = result.envelope.answeredBy?.at(-1);
        if (unit.verb && result.envelope.state === 'done' && !worked?.model) refused ??= `The ${unit.body ?? 'member'} body did not say which model answered`;
        const payer = worked && answeredProvider(worked);
        if (worked?.model && !payer) refused ??= `Nobody knows whose subscription ${worked.model} is`;
        return { left: result.envelope.left?.length ?? 0, billing: billing === 'subscription' || billing === 'credit' ? billing : undefined, minutes: m && Number.isFinite(m.minutes) && m.minutes >= 0 ? m.minutes : null, gbHours, selectedBrain: worked ? worked.model ?? undefined : result.envelope.selectedBrain?.model, brainMeasured: !!worked?.model, bodyKind: payer ?? result.envelope.selectedBrain?.provider ?? result.envelope.selectedBrain?.model.split(':')[0], code: result.envelope.code, pid: result.envelope.pid, verdict: result.envelope.state === 'done' && !refused ? 'done' as const : 'failed' as const,
          reason: refused ?? result.envelope.summary, artifacts: [] };
      } finally { release(); }
    })();
    return { elan: id, host, branch, base, done, stop: reason => controller.abort(reason) };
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
    room,
    remote: { get leaseMs() { return transport().leaseMs; },
      ready: (...a) => guardianCaptainRemote(transport(), room).ready(...a),
      run: (...a) => transport().run(...a) },
  });
}
