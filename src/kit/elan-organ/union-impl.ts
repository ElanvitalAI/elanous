import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { withFileLockSync } from '../../storage/file-lock.js';
import { debug } from '../../debug/log.js';
import { isQuotaWording, parseResetAt } from '../../llm/quota-reset.js';
import { isSameResponseModel } from '../../llm/response-model.js';
import { parseHqRelayRef } from '../../llm/brain-relay/policy.js';
import raw from '../../../graphs/policies/union-live.yaml';
import { appendReceiptRow } from '../receipt/index.js';
import { validateCodeDeliverable, validateReportReceipts, type CodeGit } from '../../worker/code-deliverable.js';
import { unionCostReceipt, type UnionCostRow } from './union-cost.js';
import { codeSliceBody, loadHeteroBodyContract } from '../hetero-body/contract.js';
import { independentOf, memberAvoids } from './union-placement.js';
import type { ElanBrain } from './brain.js';
import type { CaptainPlacement, LiveOrganDeps, LiveUnit } from './live.js';
import { openUnionWeaveRecord } from './union-weave-record.js';

/** A completed union run has one receipt even when its result is collected again. */
function appendUnionResult(root: string, row: { kind: string; runId: string; cell: string }): void {
  const path = join(root, 'union-receipts.jsonl');
  mkdirSync(root, { recursive: true });
  withFileLockSync(`${path}.lock`, () => {
    let text: string;
    try { text = readFileSync(path, 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; text = ''; }
    if (text && !text.endsWith('\n')) throw Error('Incomplete union receipt ledger');
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      const prior = JSON.parse(line);
      if (prior.kind === 'union-impl' && prior.runId === row.runId) {
        if (prior.cell !== row.cell) throw Error('Union run ID belongs to another cell');
        return;
      }
    }
    appendFileSync(path, `${JSON.stringify(row)}\n`);
  });
}

export function unionImplPolicy() {
  const p = raw.impl;
  const clamp = (n: number, floor: number, max: number) => Number.isSafeInteger(n) ? Math.min(max, Math.max(floor, n)) : floor;
  const timeoutMs = clamp(p.timeout_ms, 1000, 21_600_000);
  return { ...p, member_minutes: clamp(p.member_minutes, 1, Math.max(1, Math.floor(timeoutMs / 60_000) - 1)), acceptance_poll_ms: clamp(p.acceptance_poll_ms, 100, 60000), min_members: clamp(p.min_members, 5, 32), min_hosts: clamp(p.min_hosts, 2, 32),
    min_body_kinds: clamp(p.min_body_kinds, 2, 8), timeout_ms: timeoutMs,
    quota_resumes: clamp(p.quota_resumes, 0, 3), quota_wait_ms: clamp(p.quota_wait_ms, 1000, 86_400_000),
    max_parallel: clamp(p.max_parallel, 1, 32), max_per_brain: clamp(p.max_per_brain, 1, 32),
    room_wait_ms: clamp(p.room_wait_ms, 0, 7_200_000), room_poll_ms: clamp(p.room_poll_ms, 1000, 60_000),
    attempts: clamp(p.attempts, 1, 2), push_attempts: clamp(p.push_attempts, 1, 3) };
}
/** The body of the nth member of a role. A later attempt moves to another body: first the rest of the role's list, then the other members
 *  in takeover order. A body that is only registered is passed by there; named for a first attempt, it is refused with its reason. */
export function unionMemberBody(role: string, nth: number, attempt = 0, only?: string): string {
  const contract = loadHeteroBodyContract();
  if (only && only !== 'capsule') return codeSliceBody(contract, only);
  const list = (unionImplPolicy().member_bodies as Record<string, string[]>)[role] ?? [];
  if (!list.length) throw Error(`No member body for the union role ${role} (graphs/policies/union-live.yaml member_bodies)`);
  const first = codeSliceBody(contract, list[nth % list.length]!);
  const ladder = [...new Set([first, ...[...list.slice(nth % list.length), ...list, ...contract.codeSlice].filter(b => contract.codeSlice.includes(b))])];
  return ladder[attempt % ladder.length]!;
}
export function assertUnionPaths(files: readonly string[] | undefined, paths?: string) {
  if (paths === undefined) return;
  if (!paths.trim() || !files?.length || files.some(f => !f || f.startsWith('/') || f.includes('\\')
      || f.split('/').some(p => p === '..' || p === '.') || /[*?{}\[\]!]/.test(f) || !new Bun.Glob(paths).match(f)))
    throw Error(`Union slice outside --paths ${paths}: ${files?.join(', ') || 'missing explicit files'}`);
}
export function validateUnionUnits(units: readonly LiveUnit[]) {
  const policy = unionImplPolicy(), roles = Object.keys(policy.roles);
  if (!Array.isArray(units) || units.length < policy.min_members || units.some(u => !u || typeof u.id !== 'string' || !u.id || typeof u.goal !== 'string' || !u.goal)
      || new Set(units.map(u => u.id)).size !== units.length || roles.some(role => !units.some(u => u.role === role))
      || units.some(u => !roles.includes(u.role!))) throw Error('Invalid union decomposition');
}
export interface UnionImplPorts {
  clock?: { now(): number; wait(ms: number): Promise<void> };
  now?: () => number;
  decompose(goal: string): Promise<readonly LiveUnit[]>;
  /** `makers` = the providers whose work a reviewer reads. `host` = the only host where this route was found to answer. */
  brain(role: string, index: number, level?: number, makers?: ReadonlySet<string>, avoidHosts?: readonly string[], asked?: string): ElanBrain & { readonly host?: string };
  /** The fleet body of the nth member of a role at this attempt. Absent = the batch door's default. */
  body?(role: string, nth: number, attempt: number): string;
  /** Hosts with room now. With it, makers leave one host free for the independent check. */
  hosts?(): readonly string[];
  accept(pr: number, head: string): Promise<{ pr: number; head: string; url: string; mergeSha?: string; checks: string; landed: boolean }>;
  start: LiveOrganDeps['start']; door: LiveOrganDeps['door'];
  git: CodeGit;
  pr(branch: string, cell: string, goal: string, note?: string): Promise<number>;
  autopsy(reason: string): Promise<string>;
  /** Durable stage observation after placement and after the captain validates an attempt.
   *  Absent: the runner writes the one weave record the stage draws. Present: the caller already observes, so no second record is written. */
  stage?(event: { type: 'started' | 'done' | 'failed'; unit: string }): Promise<void>;
  /** whose subscription a provider name is · absent = the name itself */ payer?(provider: string): string;
}
/** Only the captain publishes. Rejected pushes rebase onto the shared branch; no force update. */
export function pushUnion(git: CodeGit, branch: string, attempts = unionImplPolicy().push_attempts) {
  for (let n = 0; n < attempts; n++) {
    try { git(['push', 'origin', `HEAD:refs/heads/${branch}`]); return; }
    catch (error) {
      if (n + 1 === attempts) throw error;
      git(['fetch', 'origin', `refs/heads/${branch}`]);
      git(['rebase', 'FETCH_HEAD']);
    }
  }
}
export async function runUnionImplementation(root: string, cell: string, goal: string, p: UnionImplPorts, runId: string = randomUUID(), paths?: string) {
  const now = p.now ?? p.clock?.now ?? Date.now, started = now();
  const costs: UnionCostRow[] = [];
  const policy = unionImplPolicy();
  const clock = p.clock ?? { now, wait: (ms: number) => Bun.sleep(ms) };
  const branch = `OP/union-${runId.slice(0, 8)}`;
  const rows: { unit: string; verb: string; role: string; body: string; member?: string; why?: string; host: string; pid?: number; ladderLevel?: number; brain?: string; brainMeasured?: boolean; gbHours?: number | null; ok: boolean; commit?: string; report?: { readonly kind: 'REPORT'; readonly text: string } | { id: string; path: string; title: string }[]; startedAt?: string; endedAt?: string }[] = [];
  const placements: CaptainPlacement[] = [];
  const leases = new Set<string>();
  const autopsies: string[] = [];
  const payer = (provider: string) => p.payer?.(provider) ?? provider;
  const diagnose = async (reason: string) => { try { return await p.autopsy(reason); } catch { return 'needs-human'; } };
  // The stage draws this run from one weave record. A record that cannot be written is said once; the union goes on.
  const weave = p.stage ? null : openUnionWeaveRecord(root, runId, cell, () => new Date(clock.now()).toISOString());
  let stageWarning: string | undefined;
  const stage = async (event: { type: 'started' | 'done' | 'failed'; unit: string }) => {
    if (!stageWarning && p.stage) {
      try { await p.stage(event); }
      catch (error) { stageWarning = `Stage recording failed: ${String(error)}`; }
    }
    if (event.type === 'started') {
      weave?.note('member.joined', { member: { id: event.unit, name: event.unit } });
      weave?.note('node.started', { elan: event.unit, node: event.unit });
    } else weave?.note(event.type === 'done' ? 'node.done' : 'node.failed', { elan: event.unit, node: event.unit });
  };
  const madeHosts = new Set<string>(); const madeBodies = new Set<string>(); const makerHosts = new Set<string>(); const gone = new Set<string>();
  const using = new Map<string, number>();
  let acceptance: Awaited<ReturnType<UnionImplPorts['accept']>> | undefined;
  let queued = false, partial = false, foldersLeft = 0;
  let pr: number | undefined; let failure: string | undefined; let next: string | undefined;
  const hash = (host: string) => createHash('sha256').update(host).digest('hex');
  try {
    const units = await p.decompose(goal);
    const roles = Object.keys(policy.roles);
    validateUnionUnits(units);
    for (const unit of units) assertUnionPaths(unit.files, paths);
    if (Object.values(policy.roles).some(v => !policy.verbs.includes(v))) throw Error('Unknown union verb');
    if (roles.some(r => policy.waves.flat().filter((w: string) => w === r).length !== 1)) throw Error('Every union role needs exactly one wave');
    const ordered = [...units].sort((a, b) => roles.indexOf(a.role!) - roles.indexOf(b.role!));
    p.git(['switch', '-c', branch, 'origin/main']);
    const unionBase = p.git(['rev-parse', 'HEAD']).trim();
    pushUnion(p.git, branch);
    const known = new Set<string>();
    const avoidFor = (role: string): string[] => {
      for (const h of p.hosts?.() ?? []) known.add(h);
      return independentOf(role, { known, makerHosts, madeHosts, last: placements.at(-1)?.host ?? undefined, gone });
    };
    // One launch at a time, so each sees the room the one before it took. The bodies run side by side.
    let turn: Promise<unknown> = Promise.resolve();
    const inTurn = <T>(fn: () => Promise<T>): Promise<T> => { const run = turn.then(fn); turn = run.catch(() => {}); return run; };
    const member = async (unit: LiveUnit, index: number): Promise<void> => {
      const role = unit.role!; const verb = policy.roles[role as keyof typeof policy.roles];
      /** What this attempt may not use. The server a slice names holds for its first attempt; a retry may need another. */
      const asks = (attempt: number) => attempt ? { ...unit, host: undefined } : unit;
      const avoids = (attempt: number) => memberAvoids(asks(attempt), avoidFor(role), known);
      const nth = ordered.filter(u => u.role === role).indexOf(unit);
      let brain = p.brain(role, index, 0, madeBodies, avoids(0), unit.brain), body: string | undefined;
      let complete = false, quotaResumes = 0, handFailure: string | undefined, promotion: { level: string; reason: string } | undefined;
      /** What an earlier body of this slice committed. The next one starts there, and its work still counts from the commit the slice was cut from. */
      let start = unit.start;
      for (let attempt = 0; attempt < policy.attempts && !complete; attempt++) {
        brain = p.brain(role, index, attempt, madeBodies, avoids(attempt), unit.brain);
        body = !attempt && unit.body === 'hand' ? codeSliceBody(loadHeteroBodyContract(), unit.body) : p.body?.(role, nth, attempt);
        let lease = '', launches = 0;
        const release = () => { if (leases.delete(lease)) p.door.release(runId, lease); };
        let quotaReason: string | undefined, resetAt: number | undefined, stuck: Error | undefined, held: string | undefined, startedAt: string | undefined, noRoom = false;
        const cost: UnionCostRow = { unit: unit.id, attempt, billing: 'unknown', minutes: null, gbHours: null, outcome: 'unmeasured' };
        costs.push(cost);
        let handle: Awaited<ReturnType<LiveOrganDeps['start']>> | undefined;
        try {
          if (promotion && (!body || body === 'subagent')) throw Error('L3 promotion requires a non-subagent body');
          const launch = () => inTurn(async () => {
            if ((using.get(brain.route) ?? 0) >= policy.max_per_brain) return { refused: `${brain.route} already runs ${policy.max_per_brain} members`, busy: true as const };
            lease = `${runId}-${unit.id}-${attempt}-q${quotaResumes}${launches++ ? `-w${launches}` : ''}`;
            const base = p.git(start ? ['merge-base', start, 'HEAD'] : ['rev-parse', 'HEAD']).trim();
            const isCheck = role === 'verify' || role === 'review';
            const changedFiles = isCheck && unionBase && base && unionBase !== base
              ? p.git(['diff', '--name-only', '-z', unionBase, base]).split('\0').filter(Boolean).sort()
              : [];
            const compareNote = isCheck
              ? `Compare ${unionBase}..${base} (merge-base ${unionBase}, combined head ${base}; run \`git diff ${unionBase}..${base}\`). Changed files (${changedFiles.length}): ${changedFiles.join(', ') || 'none'}.`
              : '';
            // A route that answers on one host only is launched there and nowhere else.
            const avoidHosts = [...new Set([...avoids(attempt), ...(brain.host ? [...known].filter(h => h !== brain.host) : [])])];
            const goalText = `${unit.goal}\nUnion ${cell}: ${role}. Work from ${base}. ${start ? `An earlier body of this slice stopped, and its work is commit ${start}. Your folder starts there: read \`git diff ${base}..${start}\`, keep what is right and make only what is missing. ` : ''}Never open or merge a PR. ${paths ? `Only change files matching ${paths}.` : ''} ${role === 'verify' ? `${compareNote} Run the changed tests for all union changes in ${unionBase}..${base}.` : role === 'review' ? `${compareNote} Review the combined change in ${unionBase}..${base}. Any must-fix finding means failure; do not return done. Return your review as a report, without modifying files.` : ''} ${role !== 'make' ? 'Return a non-empty report of your findings as your final answer. Do not modify or commit files.' : ''}`;
            const request = { organ: runId, lease, role, template: policy.template, brain, goal: goalText, lane: lease,
              units: [{ ...asks(attempt), start, ...(body ? { body } : {}), timeoutMin: policy.member_minutes, verb, deliverable: role === 'make' ? 'code' : 'document', base, avoidHosts }] };
            leases.add(lease);
            const opened = await p.door.open({ organ: runId, lease, isolation: 'worktree', verbs: [verb], exclude: [], units: [unit.id] }, brain, () => p.start(request));
            if ('refused' in opened) return opened;
            handle = opened.handle;
            const host = opened.host ?? handle.host;
            if (!host || avoidHosts.includes(host)) throw Error('Placement violates host independence');
            if (!attempt && unit.host && host !== unit.host) throw Error(`${unit.id} asks for ${unit.host} and was given ${host}`);
            if (role === 'make') makerHosts.add(host);
            using.set(brain.route, (using.get(brain.route) ?? 0) + 1); held = brain.route;
            placements.push({ slot: lease, units: [unit.id], host, body: opened.body, route: brain.route, reason: brain.routerReason ?? 'policy', branch: handle.branch, base, ...(start ? { start } : {}) });
            return { handle: opened.handle, host, base };
          });
          let opened = await launch();
          for (const until = clock.now() + policy.room_wait_ms; 'refused' in opened && opened.busy && !isQuotaWording(opened.refused) && clock.now() < until;) {
            release();
            await clock.wait(policy.room_poll_ms);
            opened = await launch();
          }
          if ('refused' in opened) { quotaReason = opened.refused; noRoom = !!opened.busy && !(unit.body === 'hand' && attempt === 0); if (noRoom) { queued = true; next = 'queue'; } throw Error(opened.refused); }
          const { host, base } = opened;
          if (promotion) {
            appendReceiptRow(join(root, 'union-receipts.jsonl'), { kind: 'union.member.promotion', organ: runId, slot: lease, unit: unit.id, from: 'subagent', level: promotion.level, body, reason: promotion.reason });
            promotion = undefined;
          }
          startedAt = new Date(clock.now()).toISOString();
          await stage({ type: 'started', unit: unit.id });
          debug.log('union', 'member-start', { cell, runId, unit: unit.id, role, attempt, host, route: brain.route, base, start });
          const running = opened.handle;
          let timer: ReturnType<typeof setTimeout> | undefined;
          const end = await Promise.race([running.done, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('Member timeout')), policy.timeout_ms); })]).finally(() => clearTimeout(timer));
          foldersLeft += end.left ?? 0;
          Object.assign(cost, { billing: end.billing ?? 'unknown', minutes: end.minutes ?? null, gbHours: end.gbHours ?? null, outcome: end.verdict });
          if (end.verdict !== 'done') quotaReason = end.reason;
          if (end.verdict !== 'done' || !end.pid || !end.bodyKind) throw Error(end.reason || 'Missing member receipt');
          if (!end.selectedBrain || !Number.isFinite(end.gbHours) || end.gbHours! < 0) throw Error('Missing member resource measurement');
          // `hq:<backend>` names a relay session, not a model: its answer names HQ's model, and the captain has read whose subscription that is.
          if (brain.model && !parseHqRelayRef(brain.model) && !isSameResponseModel(brain.model, end.selectedBrain)) throw Error(`Member model mismatch: selected ${brain.model}, answered ${end.selectedBrain}`);
          if (role === 'review' && [...madeBodies].some(b => payer(b) === payer(end.bodyKind!))) throw Error('Review must use another body kind');
          if (role === 'make') {
            const d = validateCodeDeliverable(end.code, base, p.git);
            assertUnionPaths(d.files, paths);
            // No await from here to the push: members that end together merge one after the other.
            try { p.git(['merge', '--no-edit', d.head]); }
            catch (error) { try { p.git(['merge', '--abort']); } catch { /* nothing to abort */ } throw error; }
            pushUnion(p.git, branch);
            rows.push({ unit: unit.id, verb, role, body: end.bodyKind, member: end.memberBody ?? body, host: hash(host), pid: end.pid, ladderLevel: attempt, brain: end.selectedBrain ?? brain.model, brainMeasured: end.brainMeasured === true, gbHours: end.gbHours ?? null, ok: true, ...(handFailure && body !== 'hand' ? { why: handFailure } : {}), commit: d.head, startedAt, endedAt: new Date(clock.now()).toISOString() });
            if (role === 'make') { madeHosts.add(host); madeBodies.add(end.bodyKind); }
            debug.log('union', 'member-end', { cell, runId, unit: unit.id, role, host, ok: true, brain: end.selectedBrain, commit: d.head });
          } else {
            const report = end.report?.kind === 'REPORT' && typeof end.report.text === 'string' && end.report.text.trim() && !/^(unknown|undefined|null)$/i.test(end.report.text.trim()) ? end.report : undefined;
            if (!report && (!end.artifacts || end.artifacts.length === 0)) throw Error('Missing report receipt: Missing member report');
            const reports = report ? [] : validateReportReceipts(end.artifacts);
            rows.push({ unit: unit.id, verb, role, body: end.bodyKind, member: end.memberBody ?? body, host: hash(host), pid: end.pid, ladderLevel: attempt, brain: end.selectedBrain ?? brain.model, brainMeasured: end.brainMeasured === true, gbHours: end.gbHours ?? null, ok: true, ...(handFailure && body !== 'hand' ? { why: handFailure } : {}), report: report ?? reports.map(({ id, path, title }) => ({ id, path, title })), startedAt, endedAt: new Date(clock.now()).toISOString() });
            debug.log('union', 'member-end', { cell, runId, unit: unit.id, role, host, ok: true, brain: end.selectedBrain, reports: reports.length });
          }
          await stage({ type: 'done', unit: unit.id });
          complete = true;
        } catch (error) {
          if (unit.body === 'hand' && body === 'hand') handFailure = String(error).slice(0, 300);
          const placed = startedAt ? placements.filter(x => x.slot === lease).at(-1)!.host! : '';
          if (startedAt && String(error).includes('pod-vanished')) gone.add(placed);
          if (startedAt) await stage({ type: 'failed', unit: unit.id });
          if (startedAt) debug.log('union', 'member-end', { cell, runId, unit: unit.id, role, attempt, ok: false, why: String(error).slice(0, 300) });
          if (handle && !('refused' in handle)) { handle.stop?.('Union member failed'); await handle.done.catch(() => {}); }
          // A slice that was finished and then turned down is not gone on from: its commit is why it was turned down.
          if (cost.outcome !== 'done' && handle && !('refused' in handle)) start = handle.made?.() ?? start;
          if (isQuotaWording(quotaReason)) {
            const now = clock.now();
            const parsed = parseResetAt(quotaReason!, new Date(now));
            const reset = parsed ? Date.parse(parsed) : NaN;
            if (quotaResumes < policy.quota_resumes && reset > now && reset - now <= policy.quota_wait_ms) {
              resetAt = reset;
              next = undefined;
            } else {
              stuck = Error('Subscription quota cannot resume: reset missing, expired, beyond policy, or resume budget exhausted');
            }
          } else {
            autopsies.push(await diagnose(String(error)));
          }
          const last = !!stuck || resetAt === undefined && (noRoom || attempt + 1 === policy.attempts || role === 'review');
          // Every attempt that started leaves its host, brain, body and reason, also when a later one succeeds.
          if (startedAt || last) rows.push({ unit: unit.id, verb, role, body: brain.family, member: body, host: placed && hash(placed), ladderLevel: attempt, brain: brain.model, ok: false,
            why: String(error).slice(0, 300), startedAt, endedAt: new Date(clock.now()).toISOString() });
          if (last) {
            next = stuck ? 'needs-human' : noRoom ? 'queue' : attempt ? 'needs-human' : autopsies.at(-1); throw stuck ?? error;
          }
          if (startedAt && body === 'subagent' && /^L3 required:/i.test(quotaReason ?? '')) promotion = { level: 'L3', reason: quotaReason! };
        } finally {
          if (held) using.set(held, using.get(held)! - 1);
          release();
        }
        if (resetAt !== undefined) {
          const record = (state: 'waiting' | 'resumed') => {
            const row = { kind: 'union-quota', cell, runId, unit: unit.id, state, resetAt: new Date(resetAt).toISOString(),
              resume: quotaResumes + 1, at: new Date(clock.now()).toISOString() };
            appendReceiptRow(join(root, 'union-receipts.jsonl'), row);
            debug.log('union', `quota-${state}`, row);
          };
          record('waiting');
          while (clock.now() < resetAt) await clock.wait(Math.min(policy.acceptance_poll_ms, resetAt - clock.now()));
          record('resumed');
          quotaResumes++;
          attempt--; // Retry this unit and brain level only; completed units stay committed.
        }
      }
    };
    for (const wave of policy.waves) {
      const todo = ordered.map((unit, index) => ({ unit, index })).filter(x => (wave as readonly string[]).includes(x.unit.role!));
      const failed: unknown[] = [];
      // A member that fails for good stops nobody else in its wave: their work is merged first.
      await Promise.all(Array.from({ length: Math.min(policy.max_parallel, todo.length) }, async () => {
        for (let x = todo.shift(); x; x = todo.shift()) try { await member(x.unit, x.index); } catch (error) { failed.push(error); }
      }));
      if (failed.length) throw failed[0];
    }
    const good = rows.filter(r => r.ok);
    if (new Set(good.map(r => r.host)).size < policy.min_hosts || new Set(good.map(r => r.body)).size < policy.min_body_kinds
        || new Set(good.map(r => `${r.host}/${r.pid}`)).size < policy.min_members) throw Error('Insufficient union diversity');
    pr = await p.pr(branch, cell, goal);
    if (!Number.isSafeInteger(pr) || pr < 1) throw Error('Invalid PR receipt');
    {
      const head = p.git(['rev-parse', 'HEAD']).trim();
      acceptance = await p.accept(pr, head);
      if (acceptance.pr !== pr || acceptance.head !== head || !acceptance.url.startsWith('https://') || !acceptance.url.endsWith(`/pull/${pr}`)
          || (acceptance.landed ? !/^[a-f0-9]{40}$/.test(acceptance.mergeSha ?? '') : acceptance.mergeSha !== undefined) || !acceptance.checks) throw Error('Invalid landing receipt');
      if (!acceptance.landed) throw Error('Union PR opened without landing');
    }
  } catch (error) {
    failure = String(error);
    if (!autopsies.length) autopsies.push(await diagnose(failure));
    // Checked work is not thrown away because the review did not finish: it becomes an ordinary PR, and the union does not count as done.
    if (pr === undefined && rows.some(r => r.role === 'verify' && r.ok)) {
      try { pr = await p.pr(branch, cell, goal, `The union stopped before its own review passed (${failure.slice(0, 200)}). Review this as an ordinary PR.`); partial = true; }
      catch (error) { debug.log('union', 'partial-pr-failed', { cell, runId, why: String(error).slice(0, 300) }); }
    }
  }
  const memberBodies: Record<string, number> = {};
  for (const r of rows) if (r.ok && r.member) memberBodies[r.member] = (memberBodies[r.member] ?? 0) + 1;
  const elapsed = now() - started;
  const elapsedMs = Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : null;
  const receipt = { kind: 'union-impl', memberBodies, foldersLeft, cell, runId, branch, status: partial ? 'PARTIAL' : queued ? 'QUEUED' : failure ? 'FAIL' : 'PASS',
    members: rows.filter(r => r.ok).map(r => ({ host: r.host, pid: r.pid, body: r.body, member: r.member, ladderLevel: r.ladderLevel, brain: r.brain, brainMeasured: r.brainMeasured, gbHours: r.gbHours })),
    hosts: new Set(rows.filter(r => r.ok).map(r => r.host)).size, verbs: rows, placements: placements.map(p => ({ ...p, host: hash(p.host!) })),
    elapsedMs, cost: unionCostReceipt(costs, elapsedMs ?? Number.NaN),
    pr, prUrl: acceptance?.url, acceptance, failure, next, autopsies, leasesLeft: leases.size, ...(stageWarning ? { stageWarning } : {}), at: new Date().toISOString() };
  appendUnionResult(root, receipt);
  weave?.close(!failure);
  debug.log('union', 'implementation', { cell, runId, status: receipt.status, hosts: receipt.hosts, pr, leasesLeft: receipt.leasesLeft });
  const weaveRecord = weave?.refused ? `Weave record unwritten: ${weave.refused}` : undefined;
  return { ...receipt, ok: !failure, ...(weaveRecord ? { weaveRecord } : {}) };
}
