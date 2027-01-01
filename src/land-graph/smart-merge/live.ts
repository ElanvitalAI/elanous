// SMART-MERGE-GRAPH — live ports of graphs/land/smart-merge.yaml: the land repo (git), the batched PR cache (resolved by the CLI),
// LLM brains (kit hunk resolver · the tier map), changed-file tsc on a remote host (land-checks-remote · pregate .d.ts overlay
// route) ⊕ focused tests on the test-run hosts (gate-remote), kit/incident cards, the TRAIN-MANAGER knowhow ledger, the
// supervisors who know the work (req/v1 requests · kit/supervision · bounded wait) and the guardian brain door (role-llm agentVoiceLlm).
// HQ never runs tsc or tests here — both go to remote hosts; no host → «unmeasured» (the train's own combined check still runs).
import { askBlock } from './block-check.js';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { gitAt } from '../../git-fs/smart-run.js';
import { policiesDir } from '../../kit/ops-values/reader.js';
import { createHash } from 'node:crypto';
import { Database } from 'bun:sqlite';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { LlmResolve } from '../../kit/smart-merge/conflict-ladder.js';
import { parseSmartMergeGraphPolicy, type KnownPatterns, type SmartMergeGraphPolicy } from './plan.js';
import type { Generator, PrGone, PrTarget, SmartMergeBoundaries, SmartMergeEnv } from './body.js';
import type { IntentAnswer } from './plan.js';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
export const SMART_MERGE_GRAPH_POLICY = join(REPO_ROOT, 'graphs/policies/smart-merge-graph.yaml');
const KIT_POLICY = join(REPO_ROOT, 'src/kit/smart-merge/policy.yaml');

const focusedProgressPath = (repo: string, root: string, pr: number) => join(root, 'land-graph', 'focused-progress',
  `${createHash('sha256').update(JSON.stringify([resolve(repo), pr])).digest('hex')}.sqlite`);
const focusedProgressTtl = () => {
  const ttl = (parseYaml(readFileSync(join(policiesDir(), 'main-red.yaml'), 'utf8')) as { lane_progress_ttl_ms?: unknown }).lane_progress_ttl_ms;
  if (typeof ttl !== 'number' || !Number.isSafeInteger(ttl) || ttl <= 0) throw Error('invalid focused progress expiry');
  return ttl;
};

/** Compare whole commit objects, allowing only synthetic author/committer timestamps to differ. */
function sameSyntheticCommit(a: string, b: string): boolean {
  const normalize = (text: string) => {
    const split = text.indexOf('\n\n');
    if (split < 0) return null;
    const header = text.slice(0, split);
    if (!/^author land-graph <land-graph@elanous\.local> [0-9]+ [+-][0-9]{4}$/m.test(header) ||
        !/^committer [^\n]+ <[^<>]+> [0-9]+ [+-][0-9]{4}$/m.test(header)) return null;
    return header.replace(/^(author|committer) ([^\n]+ <[^<>]+>) [0-9]+ [+-][0-9]{4}$/gm, '$1 $2 <timestamp>') + text.slice(split);
  };
  const first = normalize(a);
  return first !== null && first === normalize(b);
}

export const loadSmartMergeGraphPolicy = (path = SMART_MERGE_GRAPH_POLICY): SmartMergeGraphPolicy => parseSmartMergeGraphPolicy(readFileSync(path, 'utf8'));

/** Known-pattern file lists and generators from src/kit/smart-merge/policy.yaml (one source — never copied). */
export function kitKnownPatterns(path = KIT_POLICY): { known: KnownPatterns; generators: Generator[] } {
  const y = parseYaml(readFileSync(path, 'utf8')) as Record<string, any>;
  const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : []);
  const generators: Generator[] = (Array.isArray(y?.repair_lane?.generators) ? y.repair_lane.generators : [])
    .filter((g: any) => typeof g?.name === 'string' && Array.isArray(g?.when) && Array.isArray(g?.run))
    .map((g: any) => ({ name: g.name, when: strs(g.when), run: strs(g.run) }));
  return {
    known: {
      takeMain: strs(y?.repair_lane?.take_main), generated: strs(y?.v2?.generated_patterns), lockfiles: strs(y?.v2?.lockfile_paths),
      registry: [...strs(y?.registry_files?.paths), ...strs(y?.registry_files?.patterns), ...strs(y?.v2?.append_patterns)],
    },
    generators,
  };
}

export function liveEnv(repo: string, stateRoot: string): SmartMergeEnv {
  const { known, generators } = kitKnownPatterns();
  return { repo, remote: 'origin', mainBranch: 'main', landDir: join(stateRoot, 'land-graph'), known, generators };
}

/** The model a brain name stands for: `difficulty` = the tier map pick for the paths · a tier name (hard · medium · easy) · else a model id. */
export function brainModel(name: string, paths: readonly string[]): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const m = require('../../seat/model-by-difficulty.js') as typeof import('../../seat/model-by-difficulty.js');
  if (name === 'difficulty') {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return (require('../../kit/smart-merge/llm.js') as typeof import('../../kit/smart-merge/llm.js')).modelForConflict(paths);
  }
  const tier = (m.TIER_MODEL as Record<string, { model: string } | undefined>)[name];
  return tier ? tier.model : name;
}

export interface LiveBoundaryOpts {
  repo: string;
  stateRoot: string;
  resolvePr: (pr: number) => Promise<PrTarget | PrGone>;
  /** test-run hosts for the focused tests (kit/resource-facts route) — empty = focused tests unmeasured */
  focusedHosts: readonly string[];
  /** the seat raising cards / mail */
  by: string;
}

export function liveBoundaries(o: LiveBoundaryOpts, policy: SmartMergeGraphPolicy): SmartMergeBoundaries {
  return {
    resolvePr: o.resolvePr,
    brain(name, paths): LlmResolve | null {
      if (name === 'door') return doorResolve(policy);
      let model: string;
      try { model = brainModel(name, paths); } catch { return null; }
      if (!model) return null;
      return async (path, conflicted, worktree, context) => {
        const { defaultLlmResolve } = await import('../../autopilot/build/llm-conflict-merge.js');
        const { isProviderFailureOutput } = await import('../../kit/smart-merge/worktree-merge.js');
        const prev = process.env.ELANOUS_CONFLICT_MODEL;
        process.env.ELANOUS_CONFLICT_MODEL = model;
        try {
          const out = await defaultLlmResolve(path, conflicted, 'origin/main', { ...(worktree ? { worktreePath: worktree } : {}), ...(context ? { featureContext: context } : {}), mode: 'on', mergeConflictAuto: true, hunkFirstMinChars: policy.llm.hunkFirstMinChars });
          if (isProviderFailureOutput(out)) throw new Error(`provider failure (${model})`);
          return out;
        } finally {
          if (prev === undefined) delete process.env.ELANOUS_CONFLICT_MODEL; else process.env.ELANOUS_CONFLICT_MODEL = prev;
        }
      };
    },
    resumeFocusedCommit({ worktree, pr, commit, main }) {
      if (policy.verify.focusedTests === 'off') return null;
      const path = focusedProgressPath(o.repo, o.stateRoot, pr);
      if (!existsSync(path)) return null;
      try {
        const db = new Database(path, { readonly: true });
        let row: { identity: string; completed: number; started: number } | null;
        try { row = db.query('SELECT identity, completed, started FROM progress WHERE id = 1').get() as typeof row; }
        finally { db.close(); }
        const now = Date.now();
        if (!row || !Number.isSafeInteger(row.completed) || row.completed <= 0 || !Number.isSafeInteger(row.started) || row.started > now || now - row.started >= focusedProgressTtl()) return null;
        const identity: unknown = JSON.parse(row.identity);
        if (!Array.isArray(identity) || identity.length !== 3 || identity[1] !== main || typeof identity[0] !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(identity[0]) || identity[0] === commit) return null;
        const git = gitAt(worktree);
        const previous = git(['cat-file', 'commit', identity[0]]), current = git(['cat-file', 'commit', commit]);
        return previous.status === 0 && current.status === 0 && sameSyntheticCommit(previous.stdout, current.stdout) ? identity[0] : null;
      } catch { return null; } // No trustworthy prior result: run the new commit from the start.
    },
    async checks({ worktree, pr, commit, main, files }) {
      const details: string[] = [];
      let unmeasured = false;
      if (policy.verify.typecheck !== 'off' && files.some((f) => /\.[cm]?[jt]sx?$/.test(f))) {
        // changed-file tsc on the host with the most free capacity over the per-main .d.ts overlay (TSC-RADIUS) — never on HQ
        const r = spawnSync('bun', [join(REPO_ROOT, 'src/land-graph/land-checks-remote.ts'), 'tsc', String(pr), commit, main, '--repo', worktree],
          { cwd: worktree, encoding: 'utf8', timeout: 1_800_000, maxBuffer: 16 * 1024 * 1024 });
        const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
        const line = out.split('\n').filter((l) => l.startsWith('TSC_PREFLIGHT')).at(-1) ?? out.split('\n').at(-1) ?? '';
        details.push(line);
        if (/result=failed|result=conflict/.test(line)) return { verdict: 'red', detail: out.slice(-1500) };
        if (r.status !== 0 || !/^TSC_PREFLIGHT result=passed\b/.test(line)) unmeasured = true;
      }
      if (policy.verify.focusedTests !== 'off') {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const rl = require('../../kit/smart-merge/repair-lane.js') as typeof import('../../kit/smart-merge/repair-lane.js');
        const tests = rl.focusedTests(worktree, files);
        if (tests.length) {
          const { opsNumber, resolveOpsValues } = require('../../kit/ops-values/reader.js') as typeof import('../../kit/ops-values/reader.js');
          let batchSize: number;
          try {
            if (resolveOpsValues(o.stateRoot).unreadable) throw Error('ops ledger unreadable');
            batchSize = opsNumber('main-red.yaml#lane_tests_per_refresh', o.stateRoot);
          } catch (error) { return { verdict: 'unmeasured', detail: `focused test policy unreadable: ${String(error)}` }; }
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const gr = require('../../self-implement/gate-remote.js') as typeof import('../../self-implement/gate-remote.js');
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { getUserConfig } = require('../../user-config/reader.js') as typeof import('../../user-config/reader.js');
          const settings = (() => { try { return gr.resolveGateRemoteSettings(getUserConfig().gateRemote); } catch { return gr.resolveGateRemoteSettings(undefined); } })();
          const focused = rl.remoteFocused(o.focusedHosts, (host, wt, head, fs) => {
            const r = gr.runOnRemote({ repo: wt, host, mirror: settings.mirror, commit: head, argv: ['bun', 'test', ...fs], hostCap: gr.gateRemoteHostCap(settings, host), timeoutMs: 10 * 60_000 });
            return r.kind === 'ran' ? { kind: 'ran', ok: r.rc === 0, out: `${r.stdout.toString('utf8')}${r.stderr.toString('utf8')}` } : { kind: r.kind, why: r.kind === 'busy' ? `busy ${r.occupied ?? '?'}` : r.reason };
          });
          try {
            // Never reuse an observation for a movable ref. smart-merge supplies full object IDs.
            if (![commit, main].every(ref => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(ref))) throw Error('focused check requires immutable commit IDs');
            const ttl = focusedProgressTtl();
            const dir = join(o.stateRoot, 'land-graph', 'focused-progress');
            mkdirSync(dir, { recursive: true });
            const db = new Database(focusedProgressPath(o.repo, o.stateRoot, pr), { create: true });
            try {
              db.run('CREATE TABLE IF NOT EXISTS progress (id INTEGER PRIMARY KEY CHECK (id = 1), identity TEXT NOT NULL, completed INTEGER NOT NULL, started INTEGER NOT NULL)');
              const outcome = db.transaction(() => {
                const identity = JSON.stringify([commit, main, tests]);
                const row = db.query('SELECT identity, completed, started FROM progress WHERE id = 1').get() as { identity: string; completed: number; started: number } | null;
                const now = Date.now();
                if (row && (!Number.isSafeInteger(row.completed) || row.completed < 0 || !Number.isSafeInteger(row.started))) throw Error('invalid focused progress');
                const current = row && row.identity === identity && row.started <= now && now - row.started < ttl && row.completed < tests.length ? row : null;
                const start = current?.completed ?? 0;
                const batch = tests.slice(start, start + batchSize);
                const f = focused(worktree, batch, commit);
                // A failing batch is pre-existing only when those same files also fail on main.
                const onMain = (t: string) => spawnSync('git', ['cat-file', '-e', `${main}:${t}`], { cwd: worktree }).status === 0;
                const base = !f.ok && !f.transient && batch.every(onMain) ? focused(worktree, batch, main) : null;
                const preexisting = !!base && !base.ok && !base.transient;
                const detail = `focused ${batch.length} test file(s): ${f.ok ? 'green' : f.transient ? 'unmeasured' : preexisting ? `red on main too (pre-existing · ${base!.host ?? '?'})` : 'red'}${f.host ? ` on ${f.host}` : ''}`;
                if (!f.ok) return { detail, verdict: f.transient || preexisting ? 'unmeasured' as const : 'red' as const, why: f.why };
                const completed = start + batch.length;
                if (completed === tests.length) {
                  db.query('DELETE FROM progress WHERE id = 1').run();
                  return { detail, verdict: 'green' as const };
                }
                db.query('INSERT INTO progress (id, identity, completed, started) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET identity=excluded.identity, completed=excluded.completed, started=excluded.started')
                  .run(identity, completed, current?.started ?? now);
                return { detail: `${detail} · focused ${tests.length - completed} test file(s) not checked: refresh limit`, verdict: 'unmeasured' as const };
              }).immediate();
              details.push(outcome.detail);
              if (outcome.verdict === 'red') return { verdict: 'red', detail: `${details.join(' · ')}\n${outcome.why}` };
              if (outcome.verdict === 'unmeasured') unmeasured = true;
            } finally { db.close(); }
          } catch (error) { return { verdict: 'unmeasured', detail: `focused progress unavailable: ${String(error)}` }; }
        }
      }
      return { verdict: unmeasured ? 'unmeasured' : 'green', detail: details.join(' · ') || 'no code / test files to check' };
    },
    exec(argv, cwd) {
      const r = spawnSync(argv[0]!, argv.slice(1), { cwd, encoding: 'utf8', timeout: 600_000, maxBuffer: 16 * 1024 * 1024 });
      return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
    },
    card(c) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const live = require('../../kit/incident/live.js') as typeof import('../../kit/incident/live.js');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const inc = require('../../kit/incident/index.js') as typeof import('../../kit/incident/index.js');
      const io = live.liveIncidentIo(o.stateRoot, live.msgStoreMail(o.by), { domain: 'smart-merge' });
      if (!io) throw Error('Smart merge incident store unavailable');
      const raised = inc.raise(io, { key: `smart-merge:${c.pr}:${c.cls}:${c.head}`, owner: c.owner, severity: c.severity, by: c.by, refs: [`#${c.pr}`, c.head.slice(0, 12)],
        detail: `#${c.pr} @${c.head.slice(0, 12)} · ${c.cls}\n${c.detail}`, why: `smart-merge graph could not bring #${c.pr} onto main (${c.cls})` }, new Date());
      if (raised.outcome === 'refused') throw Error(raised.error ?? 'Rework incident refused');
    },
    lesson(l) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { fileAgentMemory } = require('../../loop-agent/memory.js') as typeof import('../../loop-agent/memory.js');
      const mem = fileAgentMemory(o.stateRoot, policy.lesson.agent, 'OP');
      if (mem.knowhow().text.includes(l.title)) return; // one lesson per (class · files)
      mem.addKnowhow({ title: l.title, situation: l.situation, prescription: l.prescription, measure: 'eln logs --grep smart-merge-graph --since 2h', kind: 'heuristic' }, 'smart-merge-graph');
    },
    async intent(q) {
      const answers: IntentAnswer[] = [...publishedIntent(o.stateRoot, policy, q)];
      const question = [`#${q.pr} (${q.branch} @${q.head.slice(0, 12)}) conflicts with main in ${q.files.join(', ')}.`,
        'What is each side trying to do (cell goal · done-when · is the author stuck or gone · recent incidents on these files)?',
        'Answer in a few lines — the smart-merge graph feeds it to the hunk resolver as intent.'].join('\n');
      const asked = await Promise.all(policy.intent.ask.map((to) => askSupervisor(o.stateRoot, policy.intent.from, to, q.pr, q.head, question, q.waitMs)));
      asked.forEach((a, i) => { if (a) answers.push({ from: policy.intent.ask[i]!, text: a }); });
      return answers;
    },
    async fixup(q) {
      const llm = doorLlm(policy);
      if (!llm) return null;
      const system = 'You fix a merge result that fails type-checking or tests. Make the SMALLEST edit that adapts the code to the other side\'s change (e.g. await a function that became async). Keep both sides\' behaviour. Reply with JSON only: {"files": {"<path>": "<full new file text>"}} listing only the files you changed.';
      const user = [`PR #${q.pr}. Verify error:`, q.error, q.intent ? `Intent:\n${q.intent}` : '', ...Object.entries(q.files).map(([f, t]) => `--- ${f}\n${t}`)].filter(Boolean).join('\n\n');
      const r = await llm.complete(system, user);
      const m = /\{[\s\S]*\}/.exec(r.text);
      if (!m) return null;
      try { const j = JSON.parse(m[0]) as { files?: Record<string, string> }; return j.files && typeof j.files === 'object' ? j.files : null; } catch { return null; }
    },
    now: () => Date.now(),
  };
}

/** The guardian brain door for the graph's supervisor: role-llm agentVoiceLlm (guardian route table ⊕ the world ledger's model overlay). */
function doorLlm(policy: SmartMergeGraphPolicy): import('../../loop-agent/role-llm.js').VoiceLlm | null {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const rl = require('../../loop-agent/role-llm.js') as typeof import('../../loop-agent/role-llm.js');
  const id = policy.intent.from.replace(/^loop:/, '').replace(/@\d+$/, '');
  try { return rl.agentVoiceLlm({ id, voice: { role: 'coordinator' } }, { site: 'smart-merge-graph', purpose: 'brain', timeoutMs: 600_000 }).llm; } catch { return null; }
}

/** `door` brain: the hunk resolver through the brain door — the whole file back, markers gone, both sides kept. */
function doorResolve(policy: SmartMergeGraphPolicy): LlmResolve | null {
  const llm = doorLlm(policy);
  return llm ? doorResolveWith(policy, llm) : null;
}

/** The door resolver over one brain (`complete(system, user)`) — exported for the scene (block-first · marker fallback). */
export function doorResolveWith(policy: SmartMergeGraphPolicy, llm: Pick<import('../../loop-agent/role-llm.js').VoiceLlm, 'complete'>): LlmResolve {
  return async (path, conflicted, _worktree, context) => {
    if (conflicted.length >= policy.llm.hunkFirstMinChars) {
      // SMART-MERGE-HUNK-FIRST: the door brain writes only the conflict blocks too (bytes outside them stay as git left them)
      const { resolveConflictByHunks, findConflictHunks, hasConflictMarkers, DEFAULT_MERGE_CONFLICT_INPUT_MAX_CHARS } = await import('../../autopilot/build/llm-conflict-merge.js');
      const sys = 'You resolve one git merge conflict block. ours = the PR branch, theirs = main. Keep BOTH changes — never take one side wholesale, never drop main\'s lines unless the PR deliberately removed them. Reply with the replacement lines for the block only, no markers, no markdown fences, no commentary.';
      const ctx = context ? `${context}\n` : '';
      // CLASH-BLOCK-ASKED-AGAIN: the blocks are asked in order, one at a time
      const lines = conflicted.split('\n'), blocks = findConflictHunks(conflicted) ?? []; let k = 0;
      const stitched = await resolveConflictByHunks(path, conflicted, 'origin/main', DEFAULT_MERGE_CONFLICT_INPUT_MAX_CHARS, async (prompt) => {
        const { start, end } = blocks[k++]!;
        return askBlock(path, lines.slice(start, end + 1).join('\n'), [...lines.slice(0, start), ...lines.slice(end + 1)].join('\n'), policy.llm.blockTries,
          async more => (await llm.complete(sys, `${ctx}${more}${prompt}`)).text);
      });
      // a block answer that still holds markers is no resolution → the whole-file door below (r1 m1)
      if (stitched !== null && !hasConflictMarkers(stitched)) return stitched;
    }
    const system = 'You resolve git merge conflicts. ours = the PR branch, theirs = main. Resolve hunk by hunk so BOTH changes survive — never take one side wholesale, never drop main\'s lines unless the PR deliberately removed them. Reply with the complete resolved file only, no markdown fences, no commentary.';
    const r = await llm.complete(system, [`File: ${path}`, context ?? '', '--- conflicted file ---', conflicted].join('\n'));
    const t = r.text.replace(/^```[a-z]*\n/, '').replace(/\n```\s*$/, '');
    return !t.trim() || t.endsWith('\n') || !conflicted.endsWith('\n') ? t : `${t}\n`;
  };
}

/** Ask one supervisor through req/v1 (kit/supervision/requests · ask-diagnose · subject pr:<n>) and wait for its answer ≤ waitMs. */
async function askSupervisor(stateRoot: string, from: string, to: string, pr: number, head: string, body: string, waitMs: number): Promise<string | null> {
  if (waitMs <= 0) return null;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const rq = require('../../kit/supervision/requests.js') as typeof import('../../kit/supervision/requests.js');
  let reqId: string;
  try {
    const r = await rq.createSupervisorRequest({ kind: 'ask-diagnose', from: from as `loop:${string}@${number}`, to: to as never, subject: { kind: 'pr', id: String(pr) },
      signalRef: `smart-merge:${pr}:${head.slice(0, 12)}`, body, ttlMs: waitMs }, stateRoot);
    reqId = r.reqId;
  } catch { return null; }
  const file = rq.supervisorRequestPath(reqId, stateRoot);
  const until = Date.now() + waitMs;
  // the request file is the channel (the answer = its responseReason) — read it until the deadline
  while (Date.now() < until) {
    try {
      const cur = JSON.parse(readFileSync(file, 'utf8')) as { state: string; responseReason?: string };
      if (cur.state !== 'open') return cur.state === 'accepted' || cur.state === 'done' ? cur.responseReason?.trim() || null : null;
    } catch { return null; }
    await new Promise((r) => setTimeout(r, Math.min(2000, Math.max(1, until - Date.now()))));
  }
  return null;
}

/** The PR's cell on the current board (DSP's ledger: goal · done-when · owner) · null = none matched. */
export function prCell(pr: number, head: string, branch: string, body: string, files: readonly string[], title = ''): { id: string; title: string; owner?: string; body?: string; done?: string } | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { readBoardPointer } = require('../../ops-dashboard/current-version.js') as typeof import('../../ops-dashboard/current-version.js');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { listChecklist } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { matchCell } = require('../cell-link.js') as typeof import('../cell-link.js');
    const version = readBoardPointer(); if (!version) return null;
    const items = listChecklist(version).items;
    const m = matchCell({ number: pr, head, base: 'main', draft: false, state: 'OPEN', title, author: '', files: [...files], headRef: branch, body } as import('../land-graph.js').PrInfo, items);
    const it = m ? items.find((i) => i.id === m.id) : undefined;
    return it ? { id: it.id, title: it.title, ...(it.owner ? { owner: it.owner } : {}), ...(it.body ? { body: it.body } : {}), ...(it.doneCriterion ? { done: it.doneCriterion } : {}) } : null;
  } catch { return null; }
}

/** What the supervisors already publish about this PR: its cell (DSP) · the repair lane / train rows (run doctor · train) ·
 *  TRAIN-MANAGER knowhow lines that name a conflicted file. Fail-soft: a source that cannot be read adds nothing. */
function publishedIntent(stateRoot: string, policy: SmartMergeGraphPolicy, q: { pr: number; head: string; branch: string; body: string; files: readonly string[] }): IntentAnswer[] {
  const out: IntentAnswer[] = [];
  const cell = prCell(q.pr, q.head, q.branch, q.body, q.files);
  if (cell) out.push({ from: 'DSP cell', text: [`${cell.id} — ${cell.title}`, cell.body ?? '', cell.done ? `done-when: ${cell.done}` : '', cell.owner ? `owner: ${cell.owner}` : ''].filter(Boolean).join('\n') });
  const rows = (name: string): string[] => {
    try {
      return readFileSync(join(stateRoot, 'land-graph', name), 'utf8').split('\n').filter((l) => l.includes(`"pr":${q.pr},`)).slice(-3)
        .map((l) => { try { const j = JSON.parse(l) as Record<string, unknown>; return `${String(j.at ?? '').slice(0, 16)} ${String(j.result ?? j.event ?? '')} ${String(j.why ?? j.detail ?? '').slice(0, 200)}`; } catch { return ''; } }).filter(Boolean);
    } catch { return []; }
  };
  const lane = [...rows('repair-lane.jsonl'), ...rows('train.jsonl')];
  if (lane.length) out.push({ from: 'run doctor · repair lane / train', text: lane.join('\n') });
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { fileAgentMemory } = require('../../loop-agent/memory.js') as typeof import('../../loop-agent/memory.js');
    const text = fileAgentMemory(stateRoot, policy.lesson.agent, 'OP').knowhow().text;
    const hits = text.split('\n').filter((l) => q.files.some((f) => l.includes(f))).slice(-5);
    if (hits.length) out.push({ from: `${policy.lesson.agent} knowhow`, text: hits.join('\n') });
  } catch { /* no memory */ }
  return out;
}
