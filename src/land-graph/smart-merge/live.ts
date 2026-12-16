// SMART-MERGE-GRAPH — live ports of graphs/land/smart-merge.yaml: the land repo (git), the batched PR cache (resolved by the CLI),
// LLM brains (kit hunk resolver · the tier map), changed-file tsc on a remote host (land-checks-remote · pregate .d.ts overlay
// route) ⊕ focused tests on the test-run hosts (gate-remote), kit/incident cards, the TRAIN-MANAGER knowhow ledger, the
// supervisors who know the work (req/v1 requests · kit/supervision · bounded wait) and the guardian brain door (role-llm agentVoiceLlm).
// HQ never runs tsc or tests here — both go to remote hosts; no host → «unmeasured» (the train's own combined check still runs).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { LlmResolve } from '../../kit/smart-merge/conflict-ladder.js';
import { parseSmartMergeGraphPolicy, type KnownPatterns, type SmartMergeGraphPolicy } from './plan.js';
import type { Generator, PrGone, PrTarget, SmartMergeBoundaries, SmartMergeEnv } from './body.js';
import type { IntentAnswer } from './plan.js';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
export const SMART_MERGE_GRAPH_POLICY = join(REPO_ROOT, 'graphs/policies/smart-merge-graph.yaml');
const KIT_POLICY = join(REPO_ROOT, 'src/kit/smart-merge/policy.yaml');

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
        if (r.status !== 0) unmeasured = true;
      }
      if (policy.verify.focusedTests !== 'off') {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const rl = require('../../kit/smart-merge/repair-lane.js') as typeof import('../../kit/smart-merge/repair-lane.js');
        const tests = rl.focusedTests(worktree, files);
        if (tests.length) {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const gr = require('../../self-implement/gate-remote.js') as typeof import('../../self-implement/gate-remote.js');
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { getUserConfig } = require('../../user-config/reader.js') as typeof import('../../user-config/reader.js');
          const settings = (() => { try { return gr.resolveGateRemoteSettings(getUserConfig().gateRemote); } catch { return gr.resolveGateRemoteSettings(undefined); } })();
          const focused = rl.remoteFocused(o.focusedHosts, (host, wt, head, fs) => {
            const r = gr.runOnRemote({ repo: wt, host, mirror: settings.mirror, commit: head, argv: ['bun', 'test', ...fs], hostCap: gr.gateRemoteHostCap(settings, host), timeoutMs: 10 * 60_000 });
            return r.kind === 'ran' ? { kind: 'ran', ok: r.rc === 0, out: `${r.stdout.toString('utf8')}${r.stderr.toString('utf8')}` } : { kind: r.kind, why: r.kind === 'busy' ? `busy ${r.occupied ?? '?'}` : r.reason };
          });
          const f = focused(worktree, tests, commit);
          // red on the merge → the same test files on main alone (pregate's baseline-focused rule): red there too = a failure main
          // already has, not this merge's (live #42405 12-04) · a test file main does not have keeps the merge's verdict
          const onMain = (t: string) => spawnSync('git', ['cat-file', '-e', `${main}:${t}`], { cwd: worktree }).status === 0;
          const base = !f.ok && !f.transient && tests.every(onMain) ? focused(worktree, tests, main) : null;
          const preexisting = !!base && !base.ok && !base.transient;
          details.push(`focused ${tests.length} test file(s): ${f.ok ? 'green' : f.transient ? 'unmeasured' : preexisting ? `red on main too (pre-existing · ${base!.host ?? '?'})` : 'red'}${f.host ? ` on ${f.host}` : ''}`);
          if (!f.ok && !f.transient && !preexisting) return { verdict: 'red', detail: `${details.join(' · ')}\n${f.why}` };
          if (preexisting) unmeasured = true;
          if (f.transient) unmeasured = true;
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
      if (!io) return;
      inc.raise(io, { key: `smart-merge:${c.pr}:${c.cls}`, owner: c.owner, severity: c.severity, by: c.by, refs: [`#${c.pr}`, c.head.slice(0, 12)],
        detail: `#${c.pr} @${c.head.slice(0, 12)} · ${c.cls}\n${c.detail}`, why: `smart-merge graph could not bring #${c.pr} onto main (${c.cls})` }, new Date());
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
    async askOwner(q) {
      const cell = prCell(q.pr, q.head, q.branch, q.body, q.files);
      const to = cell?.owner ? `seat:${cell.owner}` : policy.owner.fallback;
      const question = [`#${q.pr} @${q.head.slice(0, 12)}: the merge with main cannot be resolved without dropping main's lines in ${q.files.join(', ')}.`,
        q.detail.slice(0, 800), q.intent ? `Intent so far:\n${q.intent.slice(0, 1200)}` : '',
        'Reply with ONE of: «main» (main wins the conflicting hunks) · «pr» (the PR wins them) · «combine <how to combine>».'].filter(Boolean).join('\n');
      const a = await askSupervisor(o.stateRoot, policy.intent.from, to, q.pr, q.head, question, q.waitMs);
      return a ? { from: to, text: a } : null;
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
  try { return rl.agentVoiceLlm({ id, voice: { role: 'coordinator' } }, { site: 'smart-merge-graph', timeoutMs: 600_000 }).llm; } catch { return null; }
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
      const { resolveConflictByHunks, hasConflictMarkers, DEFAULT_MERGE_CONFLICT_INPUT_MAX_CHARS } = await import('../../autopilot/build/llm-conflict-merge.js');
      const sys = 'You resolve one git merge conflict block. ours = the PR branch, theirs = main. Keep BOTH changes — never take one side wholesale, never drop main\'s lines unless the PR deliberately removed them. Reply with the replacement lines for the block only, no markers, no markdown fences, no commentary.';
      const ctx = context ? `${context}\n` : '';
      const stitched = await resolveConflictByHunks(path, conflicted, 'origin/main', DEFAULT_MERGE_CONFLICT_INPUT_MAX_CHARS, async (prompt) => (await llm.complete(sys, `${ctx}${prompt}`)).text);
      // a block answer that still holds markers is no resolution → the whole-file door below (r1 m1)
      if (stitched !== null && !hasConflictMarkers(stitched)) return stitched;
    }
    const system = 'You resolve git merge conflicts. ours = the PR branch, theirs = main. Resolve hunk by hunk so BOTH changes survive — never take one side wholesale, never drop main\'s lines unless the PR deliberately removed them. Reply with the complete resolved file only, no markdown fences, no commentary.';
    const r = await llm.complete(system, [`File: ${path}`, context ?? '', '--- conflicted file ---', conflicted].join('\n'));
    const t = r.text.replace(/^```[a-z]*\n/, '').replace(/\n```\s*$/, '');
    if (!t.trim()) throw new Error('door: empty answer');
    return t.endsWith('\n') || !conflicted.endsWith('\n') ? t : `${t}\n`;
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
function prCell(pr: number, head: string, branch: string, body: string, files: readonly string[]): { id: string; title: string; owner?: string; body?: string; done?: string } | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { readBoardPointer } = require('../../ops-dashboard/current-version.js') as typeof import('../../ops-dashboard/current-version.js');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { listChecklist } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { matchCell } = require('../cell-link.js') as typeof import('../cell-link.js');
    const version = readBoardPointer(); if (!version) return null;
    const items = listChecklist(version).items;
    const m = matchCell({ number: pr, head, base: 'main', draft: false, state: 'OPEN', title: '', author: '', files: [...files], headRef: branch, body } as import('../land-graph.js').PrInfo, items);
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
