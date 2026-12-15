// FLEET-GOAL-AUTO-DECOMPOSE — the live ports of graphs/work/goal-decompose.yaml (no shadow: every port acts).
//   radius      the repo's import graph (git ls-files under size.root_prefixes · ts.preProcessFile · src/kit/tsc-radius/graph.ts
//               reverseLayers) — built once per repo per process
//   brain       src/loop-agent/role-llm.ts roleLlm(plan.llm_role) — the Elanous brain layer (usage rows · spend gate · fallback)
//   (board · card · block go to the HQ lease holder over ssh when this host's ledger CLI is fenced)
//   board       `eln release checklist add <SUB> … --predecessor <depends_on> --source parent:<PARENT>`
//   sub-cell    `eln fleet batch --goals-file <one goal with parent> --json` — the same door, the same capsules; the nested batch's
//               own decompose walk sees `parent` and launches as is
//   card        `eln decisions raise` (a 대표 decision card with the cell's open questions)
//   block       `eln release checklist set <PARENT> --disposition block` ⊕ `skip-note` (the autopsy, appended — never overwrites evidence)
// The eln argv is the batch's own (workdir contract eln.argv) so a tree universe never calls the installed eln.
import { contractFromGoal } from '../kit/goal-contract/index.js';
import { loadCellDoorPolicy, planSplitProofs } from '../kit/cell-door/index.js';
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import type { DecomposeCard, FleetDecomposePorts } from './fleet-decompose-graph.js';
import {
  childResultPr, countPastFailures, expandHomePath, outcomeState, parseOutcomeRows, subCellVerdict, subcellContractFor, subcellGoalText,
  type DecomposeGoal, type DecomposePlan, type FleetDecomposePolicy, type GoalOutcomeRow, type SubCell,
} from './fleet-decompose.js';

const graphs = new Map<string, import('../kit/tsc-radius/graph.js').ImportGraph>();

/** A stopped batch (SIGINT → abort) stops its nested sub-cell batches the same way (SIGINT: their capsules are stopped and cleaned). */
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
  /** Extra args for the nested sub-cell batch (e.g. --repo). */
  readonly batchArgs?: readonly string[];
  /** The batch's stop signal — nested sub-cell batches get SIGINT. */
  readonly signal?: AbortSignal;
  /** Optional ledger-process boundary for isolated simulations. */
  readonly ledger?: (args: readonly string[], stdin?: string) => Promise<{ ok: boolean; out: string }>;
  /** Optional `eln fleet batch` process boundary for isolated simulations (argv after `eln` · default = the contract's eln). */
  readonly batch?: (args: readonly string[]) => Promise<{ ok: boolean; out: string }>;
  /** Optional host-slot boundary (the guardian's host-claims ledger) for isolated simulations. */
  readonly hostClaim?: Parameters<typeof waitHostClaim>[3];
}

export async function liveFleetDecomposePorts(o: LiveDecomposeOptions): Promise<FleetDecomposePorts> {
  const { policy, repo } = o;
  const g = await repoImportGraph(repo, policy.size.rootPrefixes);
  const { reverseLayers } = await import('../kit/tsc-radius/graph.js');
  const eln = (args: readonly string[], timeoutMs = 0) => run([...o.eln, ...args], repo, timeoutMs, o.signal);
  // board · decision writes belong to the HQ (a worker host's ledger CLI is fenced, exit 4): when this host may not write, the same
  // command runs on the lease holder over ssh with its installed eln (12-04 live: 6/6 «원장 쓰기는 지금 본부로 보내라» on gcp4).
  const ledger = o.ledger ?? (async (args: readonly string[], stdin?: string): Promise<{ ok: boolean; out: string }> => {
    let holder: string | null = null;
    try {
      const { hqFenceDecision } = await import('../hq/hq.js');
      const d = hqFenceDecision('ledger-cli');
      holder = !d.run && d.reason !== 'no-lease' && d.holder ? d.holder : null;
    } catch { holder = null; }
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
    register: async (sub: SubCell, parent: DecomposeGoal) => {
      const contract = subcellContractFor(parent, sub);
      if (!contract) return { ok: false, detail: 'Sub-cell is missing its parent contract selection (or, for a parent without a contract, a usable «eln sim new <world>/<SCENE>» line)' };
      let proofFiles: string[];
      try { proofFiles = planSplitProofs(contract, repo, loadCellDoorPolicy()).files; }
      catch (error) { return { ok: false, detail: error instanceof Error ? error.message : String(error) }; }
      const r = await ledger(['release', 'checklist', 'add', sub.id, sub.title, '--kind', 'code', '--done', sub.doneWhen,
        '--source', `parent:${parent.cellId ?? parent.id} (FLEET-GOAL-AUTO-DECOMPOSE)`,
        '--body', `sub-cell of ${parent.cellId ?? parent.id} · files ${[...new Set([...sub.files, ...proofFiles])].join(', ')} · sim: ${sub.sim}`,
        ...(sub.dependsOn.length ? ['--predecessor', ...sub.dependsOn] : []), '--contract', '-'], JSON.stringify(contract));
      // a rerun finds its row already on the board — that row is registered
      return { ok: r.ok || /이미 있는 칸|already (?:exists|registered|on the board)/i.test(r.out), detail: r.out.split('\n').at(-1) ?? '' };
    },
    runSubCell: async (sub: SubCell, attempt: number, parent: DecomposeGoal, plan: DecomposePlan) => {
      const dir = mkdtempSync(join(tmpdir(), 'decompose-sub-'));
      try {
        const file = join(dir, 'goals.json');
        const contract = subcellContractFor(parent, sub);
        if (!contract) return { ok: false, pr: null, summary: 'sub-cell contract missing — replan the split' };
        const proofFiles = planSplitProofs(contract, repo, loadCellDoorPolicy()).files;
        const files = [...new Set([...sub.files, ...proofFiles])];
        const goal = `${subcellGoalText(parent, sub, plan)}\n\nThe cell door scaffolds these proof files in your checkout; the implementing PR must include them: ${proofFiles.join(', ') || '(none)'}.`;
        writeFileSync(file, JSON.stringify([{ contract, id: `${sub.id}#${attempt}`, goal, files, cell: sub.id, parent: parent.cellId ?? parent.id }]));
        const until = Date.now() + policy.fanOut.noSlotMaxWaitMin * 60_000; // not-policy: minutes → ms
        let r: { ok: boolean; out: string };
        let env: { state?: string; summary?: string } | undefined;
        // HOST-CLAIM-DOOR (12-06 msb1 load 124 · 16 sub-cell batches at once): the guardian grants this host's slot first — every
        // parent and lane in every process share one count (graphs/policies/host-claims.yaml kinds.decompose-sub) · refused = wait
        // and ask again inside the same bounded wait; never granted = this try is «no slot», not a failure of the cell
        const claim = await waitHostClaim(until, o.signal, policy.fanOut.noSlotWaitSec * 1000, o.hostClaim); // not-policy: s → ms
        if (!claim.granted) return { ok: false, pr: null, summary: `no slot on this host: ${claim.why}` };
        try {
        for (;;) {
          const batchArgv = ['fleet', 'batch', '--goals-file', file, '--json', ...(o.batchArgs ?? [])];
          r = o.batch ? await o.batch(batchArgv) : await eln(batchArgv);
          try { env = (JSON.parse(r.out.slice(r.out.indexOf('{'))) as { envelopes?: { state?: string; summary?: string }[] }).envelopes?.[0]; } catch { env = undefined; }
          // no free slot is capacity, not a try: wait and ask again (bounded)
          if (env?.state !== 'refused' || !/^no slot on /.test(env.summary ?? '') || Date.now() > until || o.signal?.aborted) break;
          await new Promise<void>((res) => setTimeout(res, policy.fanOut.noSlotWaitSec * 1000)); // not-policy: s → ms
        }
        const summary = env?.summary ?? r.out.slice(-600);
        return { ...subCellVerdict(env?.state, summary, sub.id), summary };
        } finally { claim.release(); }
      } finally { rmSync(dir, { recursive: true, force: true }); }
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
