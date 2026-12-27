// BRD-PR-TRIAGE-MISSION — the cmd entry of graphs/triggers/brd-pr-triage.yaml (recipe cmd:pr-triage-node · the bottleneck-doctor
// node.ts shape). One operation per graph node: observe · classify · judge · act · human · autopsy-record. The pure rules are
// ./index.ts; this file is the IO around them and the mission's files under <stateRoot>/loop-agents/brd/pr-triage/.
// The IO reads the facts the other organs already keep (no second fact source · API 0 — the gh-governor snapshot) and writes
// through the doors that already exist: the governed gh close (no branch delete) · the message store (appendOnce · provenance key)
// · the train, Gate Desk and repair lane through policy argv.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import {
  ambiguousBrief, fill, applyBrain, checkPlan, classify, emptyLedger, parsePrTriagePolicy, planCounts, planEffects, receiptCursor,
  type JobEffect, type MissionLedger, type PrFacts, type PrTriagePolicy, type TriageRow,
} from './index.js';

export const policyPath = (repo = resolve(import.meta.dir, '../../..')): string => join(repo, 'graphs', 'policies', 'pr-triage.yaml');
export const loadPolicy = (path = policyPath()): PrTriagePolicy => parsePrTriagePolicy(readFileSync(path, 'utf8'));
export const missionHome = (stateRoot: string): string => join(stateRoot, 'loop-agents', 'brd', 'pr-triage');

const factsPath = (root: string) => join(missionHome(root), 'facts.json');

type DoorResult = { ok: boolean; why?: string; stdout?: string };

export interface Ports {
  readonly facts: (stateRoot: string, nowMs: number) => Promise<PrFacts[]>;
  /** run one eln argv door · ok = the door took it */
  readonly door: (argv: readonly string[]) => DoorResult | Promise<DoorResult>;
  readonly repairHosts?: () => string[];
  /** close through the governed gh door (never deletes the branch) */
  readonly close: (pr: number, comment: string) => { ok: boolean; why?: string };
  /** post one mail once per provenance key · fresh = written now */
  readonly mail: (stateRoot: string, key: string, from: string, to: string, body: string, kind: string) => { fresh: boolean };
  readonly now: () => number;
}

interface Context {
  nodeInput: { operation: string };
  input?: { vars?: { stateRoot?: string } };
  outputs: Record<string, { outcome?: string; choice?: string } | undefined>;
}

const readJson = <T>(path: string, fallback: T): T => { try { return JSON.parse(readFileSync(path, 'utf8')) as T; } catch { return fallback; } };
function writeJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(value)); renameSync(tmp, path);
}
const appendRows = (path: string, rows: readonly unknown[]) => {
  if (!rows.length) return;
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
};

interface FactsFile { at: string; nowMs: number; prs: PrFacts[] }
interface PlanFile { at: string; rows: TriageRow[]; brief: string }

// Before live doors, A/B/C keys meant outbox-only. Preserve real close/mail decisions on upgrade.
type DoorLedger = MissionLedger & { mergedHeads?: Record<string, string> };
function loadLedger(path: string): DoorLedger {
  const old = readJson<DoorLedger>(path, emptyLedger());
  if (old.mergedHeads) return old;
  return { ...old, jobs: Object.fromEntries(Object.entries(old.jobs).filter(([k]) => !/^[ABC]:/.test(k))), repairs: {}, mergedHeads: {} };
}

export type JobPorts = Pick<Ports, 'door' | 'repairHosts'>;

export async function liveJobPorts(run?: typeof import('../../cli/land-graph-cli.js').spawnLand, repo?: string, remainingMs?: () => number): Promise<JobPorts> {
  const cli = await import('../../cli/land-graph-cli.js');
  const { elanousInvocation } = await import('../../instance/spawn-elanous.js');
  return {
    repairHosts() {
      const lane = require('../smart-merge/repair-lane.js') as typeof import('../smart-merge/repair-lane.js');
      return cli.repairFocusedHosts(lane.loadRepairPolicy()?.focusedRoute ?? 'test-run');
    },
    async door(argv) {
      // Match repair-one's focused + merge/push allowance. Smart merge runs several git operations.
      const baseTimeoutMs = argv[1] === 'repair' ? 15 * 60_000 : argv[1] === 'smart-merge' ? 10 * 60_000 : 120_000;
      const left = remainingMs?.();
      if (left !== undefined && left <= 0) return { ok: false, why: 'Door timed out (run budget exhausted)' };
      const timeoutMs = left !== undefined ? Math.max(1, Math.min(baseTimeoutMs, left)) : baseTimeoutMs;
      const inv = elanousInvocation(argv);
      const r = await (run ?? cli.spawnLand)(inv.command, inv.args, { cwd: process.cwd(), env: inv.env, timeoutMs });
      if (r.status === null && argv[1] === 'repair' && argv[2] === 'one') {
        const attempt = /^repair-push (\d+) ([a-f0-9]{40}) ([a-f0-9]{40})$/m.exec(r.stderr);
        const head = argv[argv.indexOf('--head') + 1];
        const branch = argv[argv.indexOf('--branch') + 1];
        const newHead = attempt?.[3];
        if (newHead && attempt?.[1] === argv[3] && attempt?.[2] === head && newHead !== head
          && branch && cli.repairPushConfirmed(branch, newHead, repo)) {
          return { ok: true, stdout: JSON.stringify({ pr: Number(argv[3]), head, newHead, result: 'repaired',
            why: 'Confirmed remote repair push after child interruption' }) };
        }
      }
      if (r.status === null) return { ok: false, why: `Door interrupted or timed out (limit ${timeoutMs}ms): ${r.stderr.trim().slice(0, 100)}` };
      return r.status === 0 ? { ok: true, stdout: r.stdout } : { ok: false, why: r.stderr.trim().slice(0, 160) };
    },
  };
}

async function dispatch(j: JobEffect, io: JobPorts, pol: PrTriagePolicy, root: string, at: string, merged: Record<string, string>) {
  if (!j.argv) return null;
  try {
    if (!merged[j.key]) {
      const argv = j.argv.map(a => a === '{hosts}' ? io.repairHosts?.().join(',') || '-' : a);
      const r = await io.door(argv);
      if (!r.ok) return r;
      const answer = JSON.parse(r.stdout?.trim().split('\n').at(-1) ?? '');
      if (j.cls === 'A') {
        const eligible = answer.cars.some((car: { pr: number; head: string }) => car.pr === j.pr && car.head === j.head)
          && !answer.blocked.some(([pr]: [number]) => pr === j.pr);
        return eligible ? { ok: true } : { ok: false, why: 'Green intake did not admit this head' };
      }
      if (j.cls === 'C') {
        if (answer.pr !== j.pr || answer.head !== j.head || !['repaired', 'up-to-date', 'red', 'rework', 'needs-rebuild'].includes(answer.result))
          return { ok: false, why: answer.why ?? 'Repair did not run for this head' };
        const { appendRepairRow } = await import('../smart-merge/repair-lane.js');
        appendRepairRow(root, { at, pr: j.pr, head: j.head, result: answer.result, why: answer.why, newHead: answer.newHead });
        return { ok: true };
      }
      const head = answer.result === 'up-to-date' ? j.head : ['merged', 'rebuilt'].includes(answer.result) ? answer.newHead : null;
      if (typeof head !== 'string' || !/^[a-f0-9]{40}$/i.test(head)) return { ok: false, why: 'Missing smart-merge head' };
      merged[j.key] = head;
    }
    if (!pol.afterMerge) return { ok: false, why: 'Missing post-merge gate door' };
    const gatedHead = merged[j.key]!;
    const gate = await io.door(fill(pol.afterMerge, { ...j, head: gatedHead }));
    if (!gate.ok) return gate;
    const answer: unknown = JSON.parse(gate.stdout?.trim().split('\n').at(-1) ?? '');
    if (!answer || typeof answer !== 'object') return { ok: false, why: 'Missing gate job' };
    const job = answer as { key?: unknown; kind?: unknown; status?: unknown; params?: { pr?: unknown; head?: unknown }; result?: { rc?: unknown; receiptPath?: unknown } };
    const kindAt = pol.afterMerge.indexOf('--kind');
    const kind = kindAt < 0 ? undefined : pol.afterMerge[kindAt + 1];
    const active = job.status === 'queued' || job.status === 'running';
    const answered = job.status === 'done' && job.result?.rc === 0 && typeof job.result.receiptPath === 'string' && !!job.result.receiptPath;
    if (typeof job.key !== 'string' || !job.key || !kind || job.kind !== kind || job.params?.pr !== String(j.pr)
      || job.params.head !== gatedHead || (!active && !answered)) return { ok: false, why: 'Invalid gate job response' };
    delete merged[j.key];
    return { ok: true, gatedHead };
  } catch (error) { return { ok: false, why: String(error).slice(0, 160) }; }
}

// The standing triage already owns the snapshot, lock and protected close.
// Reuse the mission's job keys and repair counts without replaying ready, mail or close.
export function standingJobs(root: string, now: Date, io: JobPorts, policy = loadPolicy()) {
  const file = join(missionHome(root), 'ledger.json');
  const ledger = loadLedger(file);
  const jobs = { ...ledger.jobs }, repairs = { ...ledger.repairs }, mergedHeads = { ...ledger.mergedHeads };
  const at = now.toISOString();
  return {
    policy, repairs,
    gated(pr: number, head: string) { return !!jobs[`B:${pr}:${head}`]; },
    pendingGate(pr: number, head: string) {
      return Object.entries(mergedHeads).find(([key, sha]) => key.startsWith(`B:${pr}:`) && sha === head)?.[0];
    },
    async send(row: TriageRow) {
      const plan = planEffects([row], policy, { ...ledger, jobs, repairs }, now);
      const job = plan.jobs[0];
      if (!job) return { state: 'launched-before' as const, why: row.why };
      const previous = job.cls === 'B' && this.pendingGate(job.pr, job.head);
      if (previous) mergedHeads[job.key] = job.head;
      const result = await dispatch(job, io, policy, root, at, mergedHeads);
      if (result?.ok) {
        if (previous) {
          jobs[previous] = at;
          delete mergedHeads[previous];
        }
        jobs[job.key] = at;
        if (job.cls === 'C') repairs[job.pr] = (repairs[job.pr] ?? 0) + 1;
        // A refreshed snapshot can already see the merged head on the next tick.
        if (job.cls === 'B' && 'gatedHead' in result && result.gatedHead) jobs[`B:${job.pr}:${result.gatedHead}`] = at;
      }
      writeJson(file, { ...ledger, jobs, repairs, mergedHeads });
      return result?.ok ? { state: 'launched' as const, why: row.why }
        : { state: 'failed' as const, why: result?.why || 'Triage door unavailable' };
    },
  };
}

/** One graph node. `ports` = live by default · the sim test passes its own world. */
export async function runPrTriageNode(context: Context, ports?: Ports, pol: PrTriagePolicy = loadPolicy()): Promise<Record<string, unknown>> {
  const root = context.input?.vars?.stateRoot ?? elanousStateRoot();
  const io = ports ?? await livePorts();
  const home = missionHome(root);
  const files = { facts: factsPath(root), plan: join(home, 'plan.json'), ledger: join(home, 'ledger.json'),
    triage: join(home, 'triage.jsonl'), outbox: join(home, 'outbox.jsonl'), last: join(home, 'last-run.json'), hitl: join(home, 'hitl.jsonl'), autopsy: join(home, 'autopsy.jsonl') };
  const op = context.nodeInput.operation;
  if (op === 'observe') {
    const nowMs = io.now();
    const prs = await io.facts(root, nowMs);
    writeJson(files.facts, { at: new Date(nowMs).toISOString(), nowMs, prs } satisfies FactsFile);
    return { outcome: 'ok', open_prs: prs.length };
  }
  const facts = readJson<FactsFile | null>(files.facts, null);
  if (!facts) throw new Error('PR triage observation is missing');
  const ledger = loadLedger(files.ledger);
  switch (op) {
    case 'classify': {
      const rows = classify(facts.prs, pol, facts.nowMs, ledger.repairs);
      const brief = ambiguousBrief(rows, pol, facts.prs);
      writeJson(files.plan, { at: facts.at, rows, brief } satisfies PlanFile);
      return { outcome: 'ok', ...planCounts(rows), ambiguous_list: brief };
    }
    case 'judge': {
      const plan = readJson<PlanFile | null>(files.plan, null);
      if (!plan) throw new Error('PR triage plan is missing');
      const brain = context.outputs.brain;
      const choice = brain?.choice ?? brain?.outcome ?? null;
      const rows = applyBrain(plan.rows, choice);
      const bad = checkPlan(rows, facts.prs, pol, facts.nowMs);
      writeJson(files.plan, { ...plan, rows } satisfies PlanFile);
      return { outcome: bad.length ? 'fail' : 'ok', violations: bad.length, first_violation: bad[0] ?? '', brain_choice: choice ?? 'none' };
    }
    case 'act': {
      const plan = readJson<PlanFile | null>(files.plan, null);
      if (!plan) throw new Error('PR triage plan is missing');
      const now = new Date(io.now());
      const p = planEffects(plan.rows, pol, ledger, now);
      const at = now.toISOString();
      const outbox: Record<string, unknown>[] = [];
      const mergedHeads = { ...ledger.mergedHeads };
      const repairs = { ...ledger.repairs };
      for (const j of p.jobs) {
        // Leave the last admitted repair its full window and time to persist the batch.
        const r = io.now() - now.getTime() >= 13 * 60_000
          ? { ok: false, why: 'Door budget reached; retry next run' }
          : await dispatch(j, io, pol, root, at, mergedHeads);
        if (j.cls === 'C' && r?.ok) repairs[j.pr] = (repairs[j.pr] ?? 0) + 1;
        outbox.push({ at, key: j.key, cls: j.cls, pr: j.pr, head: j.head, door: j.argv ?? null, state: r === null ? 'outbox' : r.ok ? 'sent' : 'failed', ...(r?.why ? { why: r.why } : {}) });
      }
      for (const c of p.closes) {
        const r = io.close(c.pr, c.comment);
        outbox.push({ at, key: c.key, cls: 'E', pr: c.pr, head: c.head, state: r.ok ? 'closed' : 'failed', ...(r.why ? { why: r.why } : {}) });
      }
      let mailed = 0;
      for (const m of p.mails) {
        if (io.mail(root, m.key, pol.mail.from, m.to, m.body, pol.mail.kind).fresh) mailed++;
        outbox.push({ at, key: m.key, cls: 'D', to: m.to, prs: m.prs, state: 'mailed' });
      }
      // a failed door / close is not remembered — the next run tries the same key again
      const failed = new Set(outbox.filter(o => o.state === 'failed').map(o => String(o.key)));
      const jobs = Object.fromEntries(Object.entries(p.ledger.jobs).filter(([k]) => !failed.has(k)));
      writeJson(files.ledger, { ...p.ledger, jobs, repairs, mergedHeads } satisfies DoorLedger);
      appendRows(files.outbox, outbox);
      appendRows(files.triage, plan.rows.map(r => ({ at: facts.at, pr: r.pr, head: r.head, cls: r.cls, why: r.why, owner: r.owner, cell: r.cell, rule: r.rule })));
      writeJson(files.hitl.replace('.jsonl', '-due.json'), p.hitl);
      writeJson(files.autopsy.replace('.jsonl', '-due.json'), p.autopsy);
      const counts = planCounts(plan.rows, p);
      writeJson(files.last, { at, ...counts, mailed, failed: failed.size });
      return { outcome: 'ok', ...counts, mailed, failed: failed.size };
    }
    case 'human': {
      // HITL: an E close held by protection for hitl_after_runs runs on the same head — one card to hitl_to (once per head).
      const due = readJson<TriageRow[]>(join(home, 'hitl-due.json'), []);
      if (due.length) {
        const key = `brd-pr-triage:hitl:${due.map(r => `${r.pr}@${r.head}`).join(',')}`;
        const body = [`[BRD · PR 트리아지 HITL] main 에 이미 있는데 보호(최근 push · hold · 손 점유) 때문에 ${pol.hitlAfterRuns}회 닫지 못한 PR ${due.length}건`,
          ...due.map(r => `#${r.pr} — ${r.closeBlocked ?? ''} — ${r.title}`.replace(/['`]/g, ' ')),
          '닫아도 되면 gh pr close 로 닫고 · 아니면 그대로 두면 다음 미션이 다시 읽는다'].join('\n');
        io.mail(root, key, pol.mail.from, pol.hitlTo, body, pol.mail.kind);
        appendRows(files.hitl, due.map(r => ({ at: new Date(io.now()).toISOString(), pr: r.pr, head: r.head, why: r.closeBlocked })));
      }
      return { outcome: 'ok', hitl: due.length };
    }
    case 'autopsy-record': {
      const due = readJson<TriageRow[]>(join(home, 'autopsy-due.json'), []);
      const a = context.outputs['autopsy-unit'];
      appendRows(files.autopsy, due.map(r => ({ at: new Date(io.now()).toISOString(), pr: r.pr, head: r.head, verdict: a?.outcome ?? 'none' })));
      // reached from a failed judge (the plan broke an invariant) → the run ends failed · from act → done
      return { outcome: context.outputs.judge?.outcome === 'fail' ? 'judge-failed' : 'ok', autopsies: due.length };
    }
    default:
      throw new Error(`Unknown PR triage node ${op}`);
  }
}

/** The live world: the organs' own files (API 0) · the governed doors. The observe sim supplies a local snapshot and receipt source. */
export async function livePorts(
  over?: Parameters<typeof import('../../cli/land-graph-cli.js').defaultLandDeps>[0],
  source?: Parameters<typeof import('../../cli/land-graph-cli.js').triageInputs>[1],
): Promise<Ports> {
  /* eslint-disable @typescript-eslint/consistent-type-imports */
  const cli = await import('../../cli/land-graph-cli.js');
  const { livePrTriagePolicy } = await import('../pr-aging/index.js');
  const { readLandReviewLive } = await import('../stage-ledger/review-live.js');
  const { loadIncidentPolicy } = await import('../../land-graph/lane-order.js');
  const { resolveOwner } = await import('../../land-graph/refusal-incident.js');
  const { matchCell } = await import('../../land-graph/cell-link.js');
  const { liveWriter } = await import('../work-pull/index.js');
  const { livePullPolicy } = await import('../work-pull/policy.js');
  const { readBoardPointer } = await import('../../ops-dashboard/current-version.js');
  const { listChecklist } = await import('../../release-loop/checklist.js');
  const { openMsgStore } = await import('../../msg/msg-store.js');
  const { appendOnce } = await import('../../msg/append-once.js');
  const deps = cli.defaultLandDeps(over);
  return {
    now: () => Date.now(),
    async facts(stateRoot, nowMs) {
      const tri = livePrTriagePolicy();
      if (!tri) throw new Error('pr-aging triage policy unreadable (green statuses)');
      const previous = readJson<FactsFile | null>(factsPath(stateRoot), null);
      const { prs, inputs } = await cli.triageInputs(deps, source, receiptCursor(previous?.prs));
      const byNo = new Map(prs.map(p => [p.number, p] as const));
      const fleet = readJson<{ rows?: { pr: number; head: string; cls: string; why: string }[] }>(join(deps.stateRoot, 'land-graph', 'pr-triage-fleet.json'), {});
      const inMain = new Map((fleet.rows ?? []).filter(r => r.cls === 'in-main').map(r => [`${r.pr}:${r.head}`, r.why] as const));
      const incident = loadIncidentPolicy();
      const items = (() => { try { const v = readBoardPointer(); return v ? listChecklist(v).items : []; } catch { return []; } })();
      const pull = livePullPolicy().policy;
      return inputs.map((t): PrFacts => {
        const info = byNo.get(t.pr);
        const m = info ? matchCell(info, items) : null;
        const item = m ? items.find(i => i.id === m.id) : undefined;
        const owner = incident ? resolveOwner({ body: t.body ?? '', headRef: t.headRef ?? '' }, incident, item ? { writer: item.writer?.seat ?? null, owner: item.owner ?? null } : null).seat : 'BRD';
        return {
          ...(info?.updatedAt ? { updatedAt: info.updatedAt } : {}), receiptStatus: t.green,
          pr: t.pr, head: t.head, title: t.title, base: t.base, branch: t.headRef ?? '', draft: t.draft, body: t.body ?? '', labels: t.labels,
          pushedAtMs: t.headAt?.at ?? null, green: t.green !== null && tri.greenStatuses.includes(t.green), olderReceipt: t.olderReceipt,
          review: (() => { try { return readLandReviewLive(stateRoot, t.pr, t.head)?.verdict ?? null; } catch { return null; } })(),
          redSteps: t.redSteps, landRefusals: t.landRefusals, inMain: inMain.get(`${t.pr}:${t.head}`) ?? null, held: t.held,
          leasedBy: item ? liveWriter(item, { nowMs }, pull) ?? null : null, cell: item?.id ?? null, owner,
        };
      });
    },
    ...await liveJobPorts(),
    close(pr, comment) {
      if (!deps.closePr) return { ok: false, why: 'no close door' };
      return deps.closePr({ number: pr } as Parameters<NonNullable<typeof deps.closePr>>[0], comment);
    },
    mail(stateRoot, key, from, to, body, kind) {
      const path = join(stateRoot, 'msg', 'messages.db');
      if (!existsSync(dirname(path))) mkdirSync(dirname(path), { recursive: true });
      const store = openMsgStore(path);
      try { return { fresh: appendOnce(store, key, () => ({ from, to, body, kind, intent: 'request', refs: [key] })).fresh }; }
      finally { store.close(); }
    },
  };
}

if (import.meta.main) {
  try {
    const path = process.env.ELANOUS_GRAPH_CONTEXT;
    if (!path) throw new Error('PR triage requires graph context');
    console.log(JSON.stringify(await runPrTriageNode(JSON.parse(readFileSync(path, 'utf8')) as Context)));
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: String(error) }));
    process.exitCode = 1;
  }
  process.exit();
}
