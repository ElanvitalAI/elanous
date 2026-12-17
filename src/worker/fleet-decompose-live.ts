// FLEET-GOAL-AUTO-DECOMPOSE — the live ports of graphs/work/goal-decompose.yaml (no shadow: every port acts).
//   radius      the repo's import graph (git ls-files under size.root_prefixes · ts.preProcessFile · src/kit/tsc-radius/graph.ts
//               reverseLayers) — built once per repo per process
//   brain       src/loop-agent/role-llm.ts roleLlm(plan.llm_role) — the Elanous brain layer (usage rows · spend gate · fallback)
//   (board · card · block go to the HQ lease holder over ssh when this host's ledger CLI is fenced)
//   board       `eln release checklist add <SUB> … --predecessor <depends_on> --source parent:<PARENT>`
//   sub-cell    make the registered cell eligible for conductor routing and follow its ledger through harvest
//   card        `eln decisions raise` (a 대표 decision card with the cell's open questions)
//   block       `eln release checklist set <PARENT> --disposition block` ⊕ `skip-note` (the autopsy, appended — never overwrites evidence)
// The eln argv is the batch's own (workdir contract eln.argv) so a tree universe never calls the installed eln.
import { effectiveStateRoot, prodInstanceRoot } from '../instance/resolve.js';
import { setTimeout as delay } from 'node:timers/promises';
import type { GoalRow } from '../kit/fleet-conductor/graph-nodes.js';
import { loadCellDoorPolicy, planSplitProofs } from '../kit/cell-door/index.js';
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, normalize } from 'node:path';
import type { DecomposeCard, FleetDecomposePorts } from './fleet-decompose-graph.js';
import {
  childResultPr, countPastFailures, expandHomePath, outcomeState, parseOutcomeRows, subcellContractFor, subcellGoalText,
  type DecomposeGoal, type FleetDecomposePolicy, type GoalOutcomeRow, type SubCell,
} from './fleet-decompose.js';

const graphs = new Map<string, import('../kit/tsc-radius/graph.js').ImportGraph>();

function run(argv: readonly string[], cwd: string, timeoutMs = 0, signal?: AbortSignal, stdin?: string): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    const child = execFile(argv[0]!, argv.slice(1), { cwd, maxBuffer: 64 << 20, killSignal: 'SIGINT', ...(timeoutMs > 0 ? { timeout: timeoutMs } : {}), ...(signal ? { signal } : {}) }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: `${String(stdout)}${stderr ? `\n${String(stderr)}` : ''}`.trim() });
    });
    if (stdin !== undefined) child.stdin?.on('error', () => {}).end(stdin);
  });
}

/** The repo's import graph (relative specifiers · .ts/.tsx · tests excluded) — the tsc-radius land-program shape. */
export async function repoImportGraph(repo: string, prefixes: readonly string[]): Promise<import('../kit/tsc-radius/graph.js').ImportGraph> {
  const key = `${repo}\0${prefixes.join(',')}`;
  const hit = graphs.get(key);
  if (hit) return hit;
  const { buildGraph } = await import('../kit/tsc-radius/graph.js');
  const ts = (await import('typescript')).default;
  const ls = await run(['git', 'ls-files', '--', ...prefixes], repo);
  const files = ls.ok ? ls.out.split('\n').filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.d.ts') && !/\.test\.tsx?$/.test(f)) : [];
  const known = new Set(files);
  const g = buildGraph(files, (file) => {
    const out: string[] = [];
    let text = '';
    try { text = readFileSync(join(repo, file), 'utf8'); } catch { return out; }
    for (const ref of ts.preProcessFile(text, true, true).importedFiles) {
      if (!ref.fileName.startsWith('.')) continue;
      const base = normalize(join(dirname(file), ref.fileName)).replace(/\.(?:js|mjs|cjs|jsx)$/, '');
      const t = [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, base].find((c) => known.has(c));
      if (t) out.push(t);
    }
    return out;
  });
  graphs.set(key, g);
  return g;
}

export function readOutcomeRows(policy: Pick<FleetDecomposePolicy, 'outcomesLedger'>): GoalOutcomeRow[] {
  const path = expandHomePath(policy.outcomesLedger);
  try { return existsSync(path) ? parseOutcomeRows(readFileSync(path, 'utf8')) : []; } catch { return []; }
}

/** One row per finished batch envelope that names a cell (`eln fleet batch` calls this after every run). */
export function appendOutcomeRows(policy: Pick<FleetDecomposePolicy, 'outcomesLedger'>, rows: readonly { cell: string; state: string; summary: string; parent?: string }[], now = new Date()): void {
  if (rows.length === 0) return;
  const path = expandHomePath(policy.outcomesLedger);
  try {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, rows.map((r) => JSON.stringify({ cell: r.cell, state: outcomeState(r.state, r.summary, r.cell), pr: childResultPr(r.summary, r.cell),
      summary: r.summary.split('\n').filter((l) => l.trim()).at(-1)?.slice(0, 400) ?? '', at: now.toISOString(), ...(r.parent ? { parent: r.parent } : {}) })).join('\n') + '\n');
  } catch { /* the ledger is observation — a write failure never fails the batch */ }
}

/** HOST-CLAIM-DOOR: ask the guardian's host door until granted, the deadline, or the stop signal. */
export async function waitHostClaim(untilMs: number, signal: AbortSignal | undefined, everyMs: number,
  claim: (kind: string) => ReturnType<typeof import('../kit/resource-facts/host-claims.js').claimHostSlot> = (k) => (require('../kit/resource-facts/host-claims.js') as typeof import('../kit/resource-facts/host-claims.js')).claimHostSlot(k),
  now: () => number = Date.now, sleep: (ms: number) => Promise<void> = (ms) => new Promise<void>((res) => setTimeout(res, ms))): Promise<ReturnType<typeof import('../kit/resource-facts/host-claims.js').claimHostSlot>> {
  let last = 'no host slot asked yet';
  for (;;) {
    if (signal?.aborted) return { granted: false, why: 'batch stopped while waiting for a host slot' };
    if (now() > untilMs) return { granted: false, why: `host slot wait over — ${last}` };
    const c = claim('decompose-sub');
    // a claim granted after the stop or past the deadline is given back at once — such a batch never starts a sub-cell
    if (c.granted && (signal?.aborted || now() > untilMs)) { c.release(); return { granted: false, why: signal?.aborted ? 'batch stopped while waiting for a host slot' : 'host slot granted past the wait — given back' }; }
    if (c.granted) return c;
    last = c.why;
    await sleep(everyMs);
  }
}

export interface LiveDecomposeOptions {
  readonly policy: FleetDecomposePolicy;
  readonly repo: string;
  /** argv prefix for «eln …» (the batch's workdir contract eln.argv). */
  readonly eln: readonly string[];
  readonly signal?: AbortSignal;
  /** Optional ledger-process boundary for isolated simulations. */
  readonly ledger?: (args: readonly string[], stdin?: string) => Promise<{ ok: boolean; out: string }>;
  /** Read the conductor on the same HQ that owns the board. */
  readonly conductorRow?: (id: string) => Promise<Pick<GoalRow, 'route' | 'status' | 'pr' | 'why' | 'summary'> | undefined>;
}

async function ledgerHolder(): Promise<string | null> {
  const { hqFenceDecision } = await import('../hq/hq.js');
  const d = hqFenceDecision('ledger-cli');
  return !d.run && d.reason !== 'no-lease' && d.holder ? d.holder : null;
}

export async function liveFleetDecomposePorts(o: LiveDecomposeOptions): Promise<FleetDecomposePorts> {
  const { policy, repo } = o;
  const g = await repoImportGraph(repo, policy.size.rootPrefixes);
  const { reverseLayers } = await import('../kit/tsc-radius/graph.js');
  const conductorRow: NonNullable<LiveDecomposeOptions['conductorRow']> = o.conductorRow ?? (async id => {
    const holder = await ledgerHolder();
    const path = 'loop-agents/fleet-conductor/ledger.json';
    if (!holder) {
      const file = join(effectiveStateRoot(), path);
      return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).goals?.[id] : undefined;
    }
    // Select on HQ so a poll never transfers the fleet's goals or credentials.
    const { shellQuote } = await import('../kit/fleet-conductor/index.js');
    const query = 'const g=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).goals?.[process.argv[2]]; console.log(JSON.stringify(g ? {route:g.route,status:g.status,pr:g.pr,why:g.why} : null))';
    const cmd = `node -e ${shellQuote(query)} "$HOME"/${shellQuote(join(basename(prodInstanceRoot()), path))} ${shellQuote(id)}`;
    const r = await run(['ssh', '-o', 'BatchMode=yes', holder, cmd], repo, policy.fanOut.noSlotWaitSec * 1000, o.signal);
    if (!r.ok) throw new Error('HQ conductor ledger unavailable');
    return JSON.parse(r.out) ?? undefined;
  });
  // board · decision writes belong to the HQ (a worker host's ledger CLI is fenced, exit 4): when this host may not write, the same
  // command runs on the lease holder over ssh with its installed eln (12-04 live: 6/6 «원장 쓰기는 지금 본부로 보내라» on gcp4).
  const ledger = o.ledger ?? (async (args: readonly string[], stdin?: string): Promise<{ ok: boolean; out: string }> => {
    const holder = await ledgerHolder();
    if (!holder) return run([...o.eln, ...args], repo, 0, o.signal, stdin);
    const q = (a: string): string => `'${a.replaceAll("'", `'\\''`)}'`;
    return run(['ssh', '-o', 'BatchMode=yes', holder, ['eln', ...args].map(q).join(' ')], repo, 0, o.signal, stdin);
  });
  const ls = await run(['git', 'ls-files', '--', ...policy.scout.roots], repo);
  const scoutFiles = ls.ok ? ls.out.split('\n').filter((f) => f.trim()) : [];
  return {
    onInfraRetry: (sub, cause) => {
      const path = expandHomePath(policy.outcomesLedger);
      const now = Date.now();
      try {
        mkdirSync(dirname(path), { recursive: true });
        const rows = existsSync(path) ? readFileSync(path, 'utf8').split('\n') : [];
        const count = rows.reduce((n, line) => {
          try { const row = JSON.parse(line); return n + (row.event === 'infra-retry' && Date.parse(row.at) > now - 60 * 60 * 1000 ? 1 : 0); } catch { return n; }
        }, 1); // 출처: current retry is included in the rolling hour
        appendFileSync(path, JSON.stringify({ event: 'infra-retry', cell: sub, at: new Date(now).toISOString(), cause, retriesPerHour: count,
          cap: policy.fanOut.infraRetryHourlyCap, tripped: count >= policy.fanOut.infraRetryHourlyCap }) + '\n');
      } catch (e) { process.stderr.write(`infra retry inspector failed: ${String(e)}\n`); }
    },
    policy,
    fileExists: (p) => existsSync(join(repo, p)),
    pathState: (p) => { try { return statSync(join(repo, p)).isDirectory() ? 'dir' : 'file'; } catch { return 'missing'; } },
    listFiles: () => scoutFiles,
    radiusOf: (files) => [...reverseLayers(g, files, policy.size.radiusDepth).keys()].filter((f) => !files.includes(f)),
    pastFailures: (cell) => countPastFailures(readOutcomeRows(policy), cell, policy),
    llm: async (system, user) => {
      const { roleLlm } = await import('../loop-agent/role-llm.js');
      const llm = roleLlm(policy.plan.llmRole, { maxTokens: policy.plan.maxTokens, site: 'fleet-decompose', timeoutMs: policy.plan.timeoutMs });
      if (!llm) throw new Error(`no brain for role ${policy.plan.llmRole} (user-config roles)`);
      return (await llm.complete(system, user)).text;
    },
    register: async (sub: SubCell, parent: DecomposeGoal, plan) => {
      const contract = subcellContractFor(parent, sub);
      if (!contract) return { ok: false, detail: 'Sub-cell is missing its parent contract selection (or, for a parent without a contract, a usable «eln sim new <world>/<SCENE>» line)' };
      let proofFiles: string[];
      try { proofFiles = planSplitProofs(contract, repo, loadCellDoorPolicy()).files; }
      catch (error) { return { ok: false, detail: error instanceof Error ? error.message : String(error) }; }
      const files = [...new Set([...sub.files, ...proofFiles])];
      const text = subcellGoalText(parent, sub, plan).split(/^## CONTRACT\s*$/m)[0]!.trimEnd();
      const body = `Split files: ${JSON.stringify(files)}\n${text}\nInclude the scaffolded proof files in the PR: ${proofFiles.join(', ') || '(none)'}.`;
      const r = await ledger(['release', 'checklist', 'add', sub.id, sub.title, '--kind', 'code', '--done', sub.doneWhen,
        '--source', `parent:${parent.cellId ?? parent.id} (FLEET-GOAL-AUTO-DECOMPOSE)`,
        '--body', body,
        ...(sub.dependsOn.length ? ['--predecessor', ...sub.dependsOn] : []), '--contract', '-'], JSON.stringify(contract));
      // a rerun finds its row already on the board — that row is registered
      return { ok: r.ok || /이미 있는 칸|already (?:exists|registered|on the board)/i.test(r.out), detail: r.out.split('\n').at(-1) ?? '' };
    },
    runSubCell: async (sub) => {
      const until = Date.now() + policy.fanOut.noSlotMaxWaitMin * 60_000;
      let requested = false;
      let last = 'awaiting conductor route';
      while (!o.signal?.aborted && Date.now() <= until) {
        const row = await conductorRow(sub.id);
        if (row) {
          // Join even a previously placed attempt. Only the conductor may retry placement.
          requested = true;
          last = `${row.status}: ${row.summary || row.why}`;
          if (row.route !== 'goal' || ['failed', 'card', 'carded'].includes(row.status)) return { ok: false, pr: null, summary: last };
          if (row.status === 'done') return { ok: !!row.pr, pr: row.pr || null, summary: last };
        } else if (!requested) {
          // Only the current dependency wave is ready. The conductor's read/route nodes deduplicate under its lock.
          const r = await ledger(['release', 'checklist', 'set', sub.id, '--priority', 'P1']);
          if (!r.ok) return { ok: false, pr: null, summary: r.out };
          requested = true;
        }
        await delay(policy.fanOut.noSlotWaitSec * 1000, undefined, { signal: o.signal }).catch(() => {});
      }
      return { ok: false, pr: null, summary: `Conductor wait ${o.signal?.aborted ? 'stopped' : 'expired'} for ${sub.id}: ${last}` };
    },
    verifyParent: async () => ({ verdict: 'unverified', detail: 'the parent done-when is judged after the sub-cell PRs land (draft PRs are not on main)' }),
    raiseCard: async (card: DecomposeCard) => {
      const q = card.questions.map((x, i) => `${i + 1}) ${x}`).join(' ');
      const r = await ledger(['decisions', 'raise', '--json', '--title', `${card.parent}: decide before launch — ${card.title}`.slice(0, 200), '--category', policy.decisionCard.category,
        '--s', `${card.parent} reached the fleet launch door`, '--c', card.why, '--q', q.slice(0, 1500),
        '--a', 'answer in the cell text (or split it) → the next fleet batch launches it',
        '--option', 'answer=Answer the questions:the cell is relaunched with the answers',
        '--option', 'defer=Defer the cell:no child starts; the cell waits',
        '--recommend', 'answer', '--why', 'a child cannot answer design questions — 12-04 night 2–4 failed tries each',
        '--pending-question', `근거: ${card.why}\n무엇이 바뀌나: 답이 칸에 들어가면 자식이 한 번에 끝낼 수 있다\n기본값 시 결과: 칸은 발사되지 않고 기다린다`,
        '--no-xcheck', 'goal-decompose graph card', '--due', `+${policy.decisionCard.dueHours}h`]);
      let id: string | null = null;
      try { id = (JSON.parse(r.out.slice(r.out.indexOf('{'))) as { id?: string }).id ?? null; } catch { id = null; }
      return { ok: r.ok, id, detail: r.out.split('\n').at(-1) ?? '' };
    },
    markBlocked: async (parent: DecomposeGoal, autopsy: string) => {
      const id = parent.cellId ?? parent.id;
      const a = await ledger(['release', 'checklist', 'set', id, '--disposition', 'block']);
      const b = await ledger(['release', 'checklist', 'skip-note', id, `[decompose blocked] ${autopsy}`.slice(0, 1500)]);
      return { ok: a.ok && b.ok, detail: `${a.out.split('\n').at(-1) ?? ''} · ${b.out.split('\n').at(-1) ?? ''}` };
    },
  };
}
