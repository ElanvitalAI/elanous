import { countFeatureQueue } from '../pipeline-check/feature-queue.js';
// kit/supply-refill live — the DSP tick node `dsp.supply-refill` (DSP-CONDUCTOR-QUEUE-PIN-REFILL). The pure decision is index.ts;
// this file owns the reads (pipeline-check reading · conductor ledger · board · ONE git dir for origin/main · open-PR snapshot) and
// the writes (conductor ledger rows under its lock · pin store · cell «대상 경로:» line · ledger.jsonl ⊕ latest.json).
// Fast authoring (12-11 OP lesson): one PR list (the gh-governor snapshot), one origin/main tree listing, one main log, then a
// fixed-string git grep per identifier — never one gh/git call per cell.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import type { ChecklistItem } from '../../release-loop/checklist.js';
import { loadFleetConductorPolicy } from '../fleet-conductor/graph-nodes.js';
import { kindOf, verifyGoal } from '../fleet-conductor/index.js';
import { withConductorLock } from '../fleet-conductor/external-goal.js';
import { withPrivateFileLock } from '../../nexus/api/private-file-lock.js';
import { loadPipelineCheckPolicy, type PipelineCheckPolicy } from '../pipeline-check/index.js';
import { extractOpenPrCellIds, type OpenPrRef } from '../supply-watermark/index.js';
import { cellTextHash, formatRefill, heldFiles, loadRefillPolicy, parsePromotion, refillTick, type BoardSlice, type HoldRow, type Pin, type PinRepo, type PromoteAnswer, type PromoteAsk, type RefillGoal, type RefillPolicy, type RefillResult } from './index.js';

export interface RefillWorld {
  now(): Date;
  /** current board ⊕ lookahead (release line order) */
  boards(lookahead: number): readonly BoardSlice[];
  /** open PRs (title · body · head) — one list */
  /** null = the list could not be read (the tick then injects nothing) */
  openPrs(): readonly OpenPrRef[] | null;
  /** git against the ONE origin/main git dir · stdout or null */
  git(args: readonly string[]): string | null;
  /** Repository used by git, when launch preflight can inspect origin/main. */
  gitDir?: string;
  /** the cell ledger write (the board's own pin line) */
  setCellBody(version: string, id: string, body: string): void;
  hotFiles(): readonly string[];
  /** ONE brain call (the ladder's pin promotion) on an LLM catalog route · the answer text · null = no answer (error · timeout) ·
   *  absent = rung (a) off (low cells go straight to the low-brief rung) */
  brain?(route: string, prompt: string, timeoutMs: number): Promise<string | null>;
}

interface PinRow extends Pin { at: string; injectedAt?: string; lintRefusedAt?: string; lintFinding?: string; version?: string; ledgerLinePending?: { version: string; files: string[] };
  /** the ladder's LLM answer for this cell (same text · reused inside refire_after_h) */
  promotion?: PromoteAnswer & { at: string } }

const readJson = <T>(p: string, fb: T): T => { try { return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as T : fb; } catch { return fb; } };
const writeJson = (p: string, v: unknown): void => { const t = `${p}.${process.pid}.tmp`; writeFileSync(t, `${JSON.stringify(v, null, 1)}\n`); renameSync(t, p); };

export const refillHome = (stateRoot: string, policy: RefillPolicy = loadRefillPolicy()): string => policy.store.dir.replace('{stateRoot}', stateRoot);

/** The supply line N — pipeline-check.yaml stages[supply] conductor_feature_queue at_least (the one source). */
export function supplyLine(p: PipelineCheckPolicy): number | null {
  const c = p.stages.find(s => s.stage === 'supply')?.checks.find(x => x.measure === 'conductor_feature_queue');
  return c?.atLeast ?? null;
}

const TARGET_LINE = /^\s*(?:대상\s*경로|target\s*paths?)\s*[:：]/iu;

/** The ladder's rung (a) asks: every pending low cell (≤ concurrency at once) · routes in policy order until one parses · never throws. */
export async function askPromotions(asks: readonly PromoteAsk[], policy: RefillPolicy, brain: NonNullable<RefillWorld['brain']>): Promise<Record<string, PromoteAnswer>> {
  const timeoutMs = policy.ladder.promote.timeout_sec * 1000;
  const routes = policy.ladder.promote.brain_routes;
  const ask = async (a: PromoteAsk): Promise<[string, PromoteAnswer]> => {
    const tried: string[] = [];
    for (const route of routes) {
      let text: string | null = null;
      try { text = await brain(route, a.prompt, timeoutMs); } catch { text = null; }
      const parsed = text === null ? null : parsePromotion(text);
      if (parsed) return [a.cell, { ok: true, route, files: parsed.files, tests: parsed.tests, world: parsed.world, textHash: a.textHash }];
      tried.push(`${route}:${text === null ? 'no-answer' : 'unparseable'}`);
    }
    return [a.cell, { ok: false, route: routes.at(-1) ?? null, reason: `no brain answer (${tried.join(' · ') || 'no route'})`, textHash: a.textHash }];
  };
  // at most `concurrency` brain turns at once (each ACP turn is a child process)
  const rows: [string, PromoteAnswer][] = [];
  for (let i = 0; i < asks.length; i += Math.max(1, policy.ladder.promote.concurrency)) {
    rows.push(...await Promise.all(asks.slice(i, i + Math.max(1, policy.ladder.promote.concurrency)).map(ask)));
  }
  return Object.fromEntries(rows);
}

export async function runSupplyRefill(stateRoot: string, world: RefillWorld): Promise<{ line: string; result: RefillResult }> {
  const policy = loadRefillPolicy();
  const home = refillHome(stateRoot, policy);
  // one refill at a time per state root — the pin store (pending cell lines) and the reading → lock window are never interleaved
  const once = (hold: boolean, scenesPlaced = 0) => withPrivateFileLock(join(home, 'tick.lock'), () => refillOnce(stateRoot, world, policy, hold, scenesPlaced), 'supply-refill', true);
  // first pass: a tier with promotions to ask is the last tier it reaches (the answers come before any lower tier widens)
  const first = once(!!world.brain);
  const pending = first.result.ladder?.pending ?? [];
  if (!pending.length || !world.brain) return first;
  // rung (a): the brain is asked OUTSIDE the tick lock (one parallel round · bounded by timeout_sec) → answers into the pin store →
  // the tick runs once more (it re-reads the queue under the conductor lock · promoted cells → medium · refused → low brief)
  const answers = await askPromotions(pending, policy, world.brain);
  const at = world.now().toISOString();
  withPrivateFileLock(join(home, 'tick.lock'), () => {
    const pinsPath = join(home, 'pins.json');
    const store = readJson<Record<string, PinRow>>(pinsPath, {});
    for (const [cell, a] of Object.entries(answers)) if (store[cell]) store[cell] = { ...store[cell]!, promotion: { ...a, at } };
    writeJson(pinsPath, store);
    appendFileSync(join(home, 'ledger.jsonl'), `${JSON.stringify({ at, event: 'supply.refill.promote', asked: pending.length,
      answers: Object.fromEntries(Object.entries(answers).map(([c, a]) => [c, a.ok ? { ok: true, route: a.route, files: a.files, world: a.world } : { ok: false, reason: a.reason }])) })}\n`);
  }, 'supply-refill', true);
  const kinds = loadFleetConductorPolicy();
  const second = once(false, first.result.injected.filter(id => kindOf(id, kinds) === 'sim-scene').length);
  const r1 = first.result, r2 = second.result;
  const injected = [...r1.injected, ...r2.injected];
  const status = r2.status === 'above-line' && r1.injected.length ? 'filled' : r2.status;
  const result: RefillResult = { ...r2, status, injected, reason: `${r2.reason} · promote asked ${pending.length}${r1.injected.length ? ` · first pass injected ${r1.injected.length}` : ''}` };
  withPrivateFileLock(join(home, 'tick.lock'), () => writeJson(join(home, 'latest.json'), { at, event: injected.length ? 'supply.refill' : 'supply.refill.check', ...result }), 'supply-refill', true);
  return { line: formatRefill(result), result };
}

function refillOnce(stateRoot: string, world: RefillWorld, policy: RefillPolicy, holdLowerTiersOnPending = false, scenesPlaced = 0): { line: string; result: RefillResult } {
  const pipeline = loadPipelineCheckPolicy();
  const conductorPolicy = loadFleetConductorPolicy();
  const now = world.now();
  const dir = refillHome(stateRoot, policy);
  mkdirSync(dir, { recursive: true });
  const conductorDir = (pipeline.sources.paths.conductor_dir ?? '{stateRoot}/loop-agents/fleet-conductor').replace('{stateRoot}', stateRoot);
  const ledger = readJson<{ goals?: Record<string, { status?: string; kind?: string; step?: { of: string } }> } | null>(join(conductorDir, 'ledger.json'), null);
  const goals = ledger?.goals ?? null;
  const queue = goals ? countFeatureQueue(goals, policy.goal_status_queued) : null;
  const last = readJson<{ facts?: { at?: string; idleHosts?: unknown[] } } | null>(join(stateRoot, pipeline.run.stateDir, 'last.json'), null);
  const age = now.getTime() - Date.parse(last?.facts?.at ?? '');
  const staleMs = pipeline.kpiLine.staleMin * 60_000;
  const idleHosts = age >= 0 && age <= staleMs && Array.isArray(last?.facts?.idleHosts) ? last!.facts!.idleHosts!.length : null;

  const pinsPath = join(dir, 'pins.json');
  const store = readJson<Record<string, PinRow>>(pinsPath, {});
  const cooldownPath = join(dir, 'cooldown.json');
  const cooldowns = readJson<Record<string, { at: string; hash: string; reason: string; files: readonly string[] }>>(cooldownPath, {});
  const refireMs = policy.refire_after_h * 3_600_000;
  const fresh = (at?: string) => !!at && now.getTime() - Date.parse(at) < refireMs;

  // SUPPLY-LIVE-FILES-DONE-HOLD: open PR numbers (one snapshot read) — a done row holds its files only while its PR is open
  // ONE snapshot per tick — the open-PR cell skip and the file hold read the same list (review r1)
  let prsCache: readonly OpenPrRef[] | null | undefined;
  const openPrList = (): readonly OpenPrRef[] | null => prsCache !== undefined ? prsCache : (prsCache = world.openPrs());
  let openCache: ReadonlySet<number> | null | undefined;
  const openPrNumbers = (): ReadonlySet<number> | null => openCache !== undefined ? openCache : (openCache = (() => {
    const prs = openPrList();
    return prs === null ? null : new Set(prs.map(p => p.number).filter((n): n is number => typeof n === 'number'));
  })());
  let boardCache: readonly BoardSlice[] | null = null;
  const boards = (): readonly BoardSlice[] => (boardCache ??= world.boards(policy.lookahead_boards));
  /** the cell's «대상 경로:» line — written, or the old first line replaced when it names other files · false = write failed */
  const writeLine = (version: string, cell: ChecklistItem, files: readonly string[]): boolean => {
    const want = `대상 경로: ${files.join(' · ')}`;
    const lines = (cell.body ?? '').split('\n');
    const first = lines.findIndex(l => l.trim());
    if (first >= 0 && lines[first]!.trim() === want) return true;
    const body = first >= 0 && TARGET_LINE.test(lines[first]!) ? [...lines.slice(0, first), want, ...lines.slice(first + 1)].join('\n') : `${want}\n${cell.body ?? ''}`;
    try { world.setCellBody(version, cell.id, body); return true; } catch { return false; }
  };
  // a cell line that failed last tick is retried first (its cell is out of the candidates now — it sits in the conductor queue)
  if (policy.cell_ledger_line) {
    for (const row of Object.values(store)) {
      if (!row.ledgerLinePending) continue;
      const cell = boards().flatMap(b => b.items).find(c => c.id === row.cell);
      // a cell missing from this read stays pending (a board read can be partial) — dropped only once written
      if (cell && writeLine(row.ledgerLinePending.version, cell, row.ledgerLinePending.files)) delete row.ledgerLinePending;
    }
  }
  let tree: Set<string> | null = null;
  const repo = (): PinRepo => {
    tree ??= new Set((world.git(['ls-tree', '-r', '--name-only', 'origin/main']) ?? '').split('\n').filter(Boolean));
    return {
      tree,
      grepMany: terms => {
        const map = new Map<string, string[]>();
        if (!terms.length) return map;
        // -o prints «origin/main:<path>:<matched term>» per hit — one git call answers every term
        const out = world.git(['grep', '-o', '-I', '-F', ...terms.flatMap(t => ['-e', t]), 'origin/main', '--', ...policy.pin.path_roots.map(r => r.replace(/\/$/u, ''))]);
        if (out === null) return null;
        for (const line of out.split('\n')) {
          const m = /^origin\/main:(.+):([^:]+)$/u.exec(line);
          if (!m) continue;
          const files = map.get(m[2]!) ?? [];
          if (!files.includes(m[1]!)) files.push(m[1]!);
          map.set(m[2]!, files);
        }
        return map;
      },
    };
  };

  const decision = refillTick({ queue, need: supplyLine(pipeline), idleHosts, holdLowerTiersOnPending, scenesPlaced }, policy, {
    boards: () => boards(),
    exclusions: () => ({
      mainLog: world.git(['log', 'origin/main', `--since=${new Date(now.getTime() - policy.main_window_days * 86_400_000).toISOString()}`, '--format=%s%n%b']),
      openPrCells: (() => { const prs = openPrList(); return prs === null ? null : extractOpenPrCellIds(prs); })(),
      conductorLive: new Set(Object.entries(goals ?? {}).filter(([, g]) => policy.goal_status_live.includes(g.status ?? '')).flatMap(([id, g]) => g.step ? [id, g.step.of] : [id])),
      // a cell the authoring lint refused is not re-authored inside the same window (no grep budget spent on it every tick)
      recentlyInjected: new Set(Object.values(store).filter(p => fresh(p.injectedAt) || fresh(p.lintRefusedAt)).map(p => p.cell)),
      // the inject lock's own clash set, known at authoring (SUPPLY-CANDIDATE-TIER-WIDEN)
      liveFiles: heldFiles(goals, policy, openPrNumbers(), now.getTime()),
    }),
    repo,
    cooldown: (cell, liveFiles) => {
      const row = cooldowns[cell.id];
      if (!row || row.hash !== cellTextHash(cell)) return;
      const age = now.getTime() - Date.parse(row.at);
      if (!(age >= 0) || !policy.cooldown_min) return;
      if (row.reason === 'live-files' && !row.files.some(f => liveFiles.some(b => f === b || f.startsWith(b + '/') || b.startsWith(f + '/')))) return;
      return age < policy.cooldown_min * 60_000 ? 'skip' : 'retry';
    },
    recordCooldown: entries => {
      for (const { pin, reason } of entries) cooldowns[pin.cell] = { at: now.toISOString(), hash: pin.textHash ?? '', reason, files: pin.files };
      writeJson(cooldownPath, cooldowns);
    },
    hot: () => new Set(world.hotFiles()),
    // rung (a) only when the world has a brain · an answer for other text or older than refire_after_h is asked again
    ...(world.brain ? { promotion: (cell: string, textHash: string) => {
      const a = store[cell]?.promotion;
      return a && a.textHash === textHash && fresh(a.at) ? a : undefined;
    } } : {}),
    clock: () => Date.now(),
    isScene: id => kindOf(id, conductorPolicy) === 'sim-scene',
    verify: goal => {
      const errors = verifyGoal(goal.id, goal.goal, conductorPolicy);
      if (errors.length) return errors;
      try {
        if (!world.gitDir) return [];
        const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
        const main = spawnSync('git', ['-C', world.gitDir, 'rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main^{commit}'], { encoding: 'utf8', timeout: 5_000 });
        if (main.status !== 0 || !main.stdout.trim()) return [];
        const { preflightBatchGoal } = require('../../worker/fleet-batch-preflight.js') as typeof import('../../worker/fleet-batch-preflight.js');
        const { error } = preflightBatchGoal({ id: goal.id, goal: goal.goal, files: goal.files, contract: goal.contract }, world.gitDir, now, undefined, 'refs/remotes/origin/main');
        return error ? [error] : [];
      } catch {
        return [];
      }
    },
    inject: (rows: readonly RefillGoal[], need: number) => {
      const at = now.toISOString();
      const w = withConductorLock(conductorDir, `dsp-supply-refill-${process.pid}`, now, policy.conductor_lock_stale_min, l => {
        const injected: string[] = [];
        // re-count under the lock — another writer may have filled the queue since the reading
        let queued = countFeatureQueue(l.goals, policy.goal_status_queued);
        // … and the file groups of live rows (this organ's rows carry `files`) — one goal per file group across writers too
        const taken = heldFiles(l.goals as Record<string, HoldRow>, policy, openPrNumbers(), now.getTime());
        const clash = (files: readonly string[]) => files.some(f => taken.some(t => t === f || t.startsWith(`${f}/`) || f.startsWith(`${t}/`)));
        for (const g of rows) {
          const kind = kindOf(g.id, conductorPolicy) === 'sim-scene' ? 'sim-scene' : 'implement';
          if (kind === 'implement' && queued >= need) continue;
          if (clash(g.files)) continue;
          const prior = l.goals[g.id];
          if (prior && policy.goal_status_live.includes(prior.status)) continue;
          // A scene cell asks for proof only: it goes to the light bodies and is no feature supply (12-22: 122 of them went out as implementation).
          l.goals[g.id] = {
            id: g.id, version: g.version, kind, world: 'ops', priority: g.priority, title: g.title, done: g.done, route: 'goal',
            why: `DSP supply-refill · pin ${g.confidence}${g.ladder !== 'node' ? ` (${g.ladder})` : ''} ${g.files.join(' · ')} (DSP-CONDUCTOR-QUEUE-PIN-REFILL)`,
            status: 'verified', attempts: 0, at, goal: g.goal, contract: g.contract, brain: 'llm', triedHosts: [],
          };
          (l.goals[g.id] as unknown as { files: string[] }).files = [...g.files];
          taken.push(...g.files);
          injected.push(g.id);
          if (kind === 'implement') queued++;
        }
        return injected;
      });
      return w.ok ? { ok: true as const, injected: w.value } : { ok: false as const, busy: w.busy };
    },
    recordPins: (pins, injected, lintRefused = {}) => {
      const at = now.toISOString();
      for (const p of pins) {
        const prev = store[p.cell];
        const refused = lintRefused[p.cell];
        store[p.cell] = { ...p, at: prev && fresh(prev.at) ? prev.at : at, ...(prev?.promotion ? { promotion: prev.promotion } : {}), ...(injected.includes(p.cell) ? { injectedAt: at } : prev?.injectedAt ? { injectedAt: prev.injectedAt } : {}),
          ...(refused ? { lintRefusedAt: at, lintFinding: refused } : prev?.lintRefusedAt ? { lintRefusedAt: prev.lintRefusedAt, lintFinding: prev.lintFinding } : {}) };
      }
      writeJson(pinsPath, store);
    },
    ledgerLine: (version: string, cell: ChecklistItem, files: readonly string[]) => {
      if (writeLine(version, cell, files)) return;
      // the pin store keeps it — the next tick retries before anything else
      const row = store[cell.id];
      if (row) { row.ledgerLinePending = { version, files: [...files] }; writeJson(pinsPath, store); }
    },
  });
  writeJson(pinsPath, store);
  // Keep independent clocks under tick.lock. A fresh pipeline sample cannot clear a blind
  // conductor read, and a missing timestamp starts at first observation, never at epoch.
  const path = join(dir, 'signal-gaps.json');
  const gaps = readJson<{ pipeline?: number; refill?: number } | null>(path, null);
  const ms = now.getTime();
  const since = (previous?: number) => typeof previous === 'number' && previous <= ms ? previous : ms;
  const pipelineSince = idleHosts !== null ? undefined
    : Math.min(since(gaps?.pipeline), age >= 0 ? ms - age : ms);
  const refillSince = decision.status === 'unknown' ? since(gaps?.refill) : undefined;
  if (pipelineSince !== gaps?.pipeline || refillSince !== gaps?.refill) {
    writeJson(path, { pipeline: pipelineSince, refill: refillSince });
  }
  const overdue = [pipelineSince, refillSince].some(t => t !== undefined && ms - t > staleMs);
  const result: RefillResult = overdue ? { ...decision, alarm: 'unknown-signal' } : decision;
  const row = { at: now.toISOString(), event: result.injected.length ? 'supply.refill' : 'supply.refill.check', ...result };
  appendFileSync(join(dir, 'ledger.jsonl'), `${JSON.stringify(row)}\n`);
  writeJson(join(dir, 'latest.json'), row);
  return { line: formatRefill(result), result };
}

/** Live wiring (the DSP tick). HQ only — the conductor ledger is the HQ's. */
export async function liveSupplyRefill(stateRoot: string): Promise<string> {
  const { declaredHqHost } = await import('../../hq/declaration.js');
  const { hqLocalHostName } = await import('../../hq/hq.js');
  const hostKey = (h: string) => h.toLowerCase().split('.')[0] ?? '';
  const hq = declaredHqHost();
  if (!hq || hostKey(hq) !== hostKey(hqLocalHostName())) return 'supply refill: HQ only';
  const { listChecklist, setItem } = await import('../../release-loop/checklist.js');
  const { releaseBoards, releaseLine } = await import('../../release-loop/release-line.js');
  const { readOpenPrSnapshotFile } = await import('../gh-governor/open-pr-snapshot.js');
  const { difficultyRulesOf, loadLlmPack } = await import('../resource-facts/llm-pack.js');
  const { fedGitDir } = await import('../../fed-state/kpi.js');
  const gitDir = fedGitDir();
  const pipeline = loadPipelineCheckPolicy();
  const { line } = await runSupplyRefill(stateRoot, {
    gitDir,
    now: () => new Date(),
    boards: lookahead => releaseBoards(lookahead, releaseLine(lookahead, { ledgerRoot: stateRoot }))
      .map(v => ({ version: v, items: listChecklist(v, stateRoot).items })),
    openPrs: () => { try { return readOpenPrSnapshotFile(stateRoot, { slug: null, cwd: process.cwd() })?.prs ?? null; } catch { return null; } },
    git: args => {
      try { return execFileSync('git', ['--git-dir', gitDir, ...args], { encoding: 'utf8', timeout: pipeline.sources.gitTimeoutSec * 1000, maxBuffer: 64 * 1024 * 1024 }); } catch (e) {
        // git grep exits 1 on «no match» — an empty answer, not a failure
        const st = (e as { status?: number; stdout?: string }).status;
        return st === 1 && args[0] === 'grep' ? '' : null;
      }
    },
    setCellBody: (version, id, body) => { setItem(version, id, { body }, 'DSP'); },
    hotFiles: () => { const { raw } = loadLlmPack(); return raw ? difficultyRulesOf(raw).hotFiles : []; },
    brain: liveLadderBrain,
  });
  return line;
}

/** The ladder's brain: an LLM catalog route (graphs/policies/llm/catalog.yaml — the one place a model id lives) → its provider ·
 *  one text-only turn (no tools) · the joined answer · null on any failure or timeout. */
export async function liveLadderBrain(route: string, prompt: string, timeoutMs: number): Promise<string | null> {
  const { resolveBrain } = await import('../brain-supply/live.js');
  const brain = resolveBrain(route);
  if (!brain) return null;
  const llm = await import('../../llm.js');
  const provider = brain.provider ? llm.PROVIDERS[brain.provider] : llm.getProvider(brain.model);
  if (!provider) return null;
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // the wall clock is ours, not the provider's: an ACP child that ignores the abort signal still ends this call at timeoutMs
  // (12-11 dry run: agy ACP turns outlived their abort by minutes)
  const deadline = new Promise<null>(resolve => { timer = setTimeout(() => { ac.abort(); resolve(null); }, timeoutMs); });
  const turn = (async (): Promise<string | null> => {
    let text = '';
    for await (const chunk of provider.chat([{ role: 'user', content: prompt }], { model: brain.model, tools: [], toolChoice: 'none', signal: ac.signal } as never)) {
      if (typeof chunk === 'string') text += chunk;
    }
    return text.trim() || null;
  })().catch(() => null);
  try { return await Promise.race([turn, deadline]); } finally { clearTimeout(timer); }
}
