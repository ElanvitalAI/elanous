// SIM-WORLD elan · USER-FOLDER-NO-GIT — a plain folder is a first-class project (대표 12-04 09:53 «git 없는 가정도 지금처럼 잘해서
// 처리해야 합니다»). Most people who open Elanous on their own folder have no git: the chat must write there, an organ must run
// there and deliver, the Work shelf must show what it made, and what the Elans learned must stay — with git absent.
//   plain folder (no .git here or above · every git call is recorded and throws, as on a machine with no git installed)
//   → chat: the first tool write resolves to the folder itself (no worktree) and the file lands there
//   → organ: research-brief installed from its plugin pack runs on the live driver; each part's body is the real child-harness
//     driver in a plain contract dir (no checkout) — the captain's real aggregate checks it, the owner approves → delivered
//   → shelf: the organ's event lines go through the real Work API (POST /v1/organs/<organ>/events) → GET /v1/artifacts lists
//     both artifacts with their files on this host
//   → memory: each Elan's lesson is written to the real graph memory store and recalled back; the organ's memory.saved line is
//     on its board.  Git calls: 0.
// Faked boundaries only: the brain's reply (a stand-in process that writes the envelope) · git (absent) · the owner's answer.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createToolCwdResolver } from '../../../boot/tool-cwd.js';
import { resolveMainRepoRoot } from '../../../git-fs/worktree.js';
import { createSqliteGraphMemoryPort } from '../../../graph-runner/memory-scopes.js';
import { shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import { runAggregate } from '../../../kit/elan-organ/aggregate-package.js';
import { readArtifactEnvelopes } from '../../../kit/elan-organ/artifact.js';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import type { OrganEventLine } from '../../../kit/elan-organ/events.js';
import { driveLiveOrgan, type LiveElanEnd, type LiveOrganDeps } from '../../../kit/elan-organ/live.js';
import { installedOrganPacks } from '../../../kit/elan-organ/organ-packs.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick, type OrganState } from '../../../kit/elan-organ/tick.js';
import { createElanMemory } from '../../../loop-agent/v5/elan-memory.js';
import { installPlugin } from '../../../plugins/install/plugin-install.js';
import { createArtifactsLedger } from '../../../work-canvas/artifacts-ledger.js';
import { createOrganEventStore } from '../../../work-canvas/organ-event-store.js';
import { handleWorkCanvas } from '../../../work-canvas/work-canvas-api.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import type { FleetDriverPolicy } from '../../../worker/fleet.js';
import { resolveCurrentElanWorkdir } from '../../../worker/workdir-contract.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK = join(REPO, 'plugins', 'research-brief');
const PROJECT = 'kd-plain';

// the brain stand-in: the part's role rides in its goal; it writes the role's document and its elan-artifact@1 envelope
const BRAIN = `
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const dir = process.env.ELANOUS_ELAN_ARTIFACTS;
const role = /\\[role:([a-z-]+)\\]/.exec(process.argv.slice(2).join(' '))[1];
const id = role === 'writer' ? 'report.brief' : 'research.notes';
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, id + '.md'), '# ' + id + '\\n3 sources\\n');
writeFileSync(join(dir, id + '.artifact.json'), JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id, kind: 'doc', title: id,
  path: join(dir, id + '.md'), producedBy: { elan: 'sim', template: 'sim', role }, version: 1, facts: { headline_value: 3, source_count: 3 } }));
process.stdout.write(JSON.stringify({ graphId: 'work-run-research', runId: 'r-sim', status: 'done', path: ['make-doc', 'verify', 'done'] }) + '\\n');
`;

export async function userFolderNoGit(): Promise<{ ok: boolean; reason?: string; observed: Record<string, unknown> }> {
  const dir = mkdtempSync(join(tmpdir(), 'user-folder-no-git-'));
  const gitCalls: string[] = [];
  const observed: Record<string, unknown> = { gitCalls };
  const runs: string[] = [];
  try {
    const plain = join(dir, PROJECT); mkdirSync(plain, { recursive: true }); // the person's folder: no .git here or above (tmpdir)
    writeFileSync(join(plain, 'README.md'), '# KD event\n');
    const noGit = (cwd: string, args: readonly string[]): never => { gitCalls.push(`${cwd}: git ${args.join(' ')}`); throw new Error('git: command not found'); };

    // ── 1. chat: the first tool write in the plain folder ──
    let worktrees = 0;
    const chat = createToolCwdResolver({ tools: 'all' }, {
      cwd: plain, instanceKind: 'prod', envToolCwd: undefined,
      resolveMainRepoRoot: (c) => resolveMainRepoRoot(c, (cwd, args) => noGit(cwd, args)),
      createWorktree: () => { worktrees += 1; throw new Error('a plain folder has no worktree'); },
    });
    let writeCwd: string | null = null;
    try { writeCwd = chat.resolveWriteCwd(); writeFileSync(join(writeCwd, 'notes.md'), 'venue: Nurion hall\n'); } catch (e) { observed.chatError = String(e); }
    observed.chat = { writeCwd: writeCwd === plain ? '<plain>' : writeCwd, worktrees, wrote: existsSync(join(plain, 'notes.md')) };
    if (writeCwd !== plain || !existsSync(join(plain, 'notes.md'))) return { ok: false, reason: `the chat could not write in the plain folder: ${String(observed.chatError ?? writeCwd)}`, observed };

    // ── 2. organ: research-brief from its plugin pack, each part on a plain child-harness body ──
    const state = join(dir, 'state'); mkdirSync(state, { recursive: true });
    await installPlugin(PACK, { root: state, yes: true, cwd: REPO });
    const organ = loadOrgans(REPO, shippedVerbCatalog().catalog, installedOrganPacks(state)).find(o => o.name === 'research-brief');
    if (!organ?.spec) return { ok: false, reason: `research-brief did not load from its pack: ${organ?.errors.join(' · ') ?? 'absent'}`, observed };
    const sp = organ.spec;
    const brainJs = join(dir, 'brain.cjs'); writeFileSync(brainJs, BRAIN);
    const host = { ...realChildHarnessHost, git: (cwd: string, args: readonly string[]): string => noGit(cwd, args) };
    const policy: FleetDriverPolicy = {
      id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
      collectTailLines: 5, defaultRuntime: 'graph',
      runtimes: { graph: ['false'], 'work-graph': [process.execPath, brainJs, '{work_graph}', '{work_input}'] },
      cost: { rssMb: null, minutes: null, source: 'sim' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
    };
    const driver = createChildHarnessFleetDriver(host, { afterDone: null });
    const memRoot = join(dir, 'memory');
    const port = createSqliteGraphMemoryPort({ root: memRoot, identity: { memberId: 'member-1', universe: 'sim', provenance: 'sim' } });
    const lessons: string[] = [];
    const runBody = async (role: string, goal: string, elan: string): Promise<LiveElanEnd> => {
      const workdir = resolveCurrentElanWorkdir({ run: `sim-user-folder-${role}-${process.pid}-${Date.now()}`, repo: plain });
      runs.push(workdir.runDir);
      let result: { ok: boolean } | null = null;
      const s = await driver.spawn({ goal: `${goal} [role:${role}]`, owner: elan, params: { repo: plain, deliverable: 'document', workdir } }, policy,
        (e) => { if (e.kind === 'result') result = { ok: e.ok }; });
      for (let i = 0; i < 400 && !result; i++) await new Promise(r => setTimeout(r, 25));
      const end = driver.end(s.ref);
      await driver.cleanup?.(s.ref, policy);
      const envelopes = readdirSync(join(workdir.runDir, 'bodies')).flatMap(b => readArtifactEnvelopes(join(workdir.runDir, 'bodies', b, workdir.layout.artifacts)).envelopes);
      // what the Elan learned stays (elan-life: episode → Elan memory) — in the person's memory store, not in a repo
      const memory = createElanMemory({ port, tenant: 'member-1', template: `research-brief-${role}`, area: PROJECT, instance: elan, forgetAfterD: 30 });
      await memory.record('lesson.rung', `${role} delivered ${envelopes.map(e => e.id).join(',')} from a plain folder`);
      lessons.push(...(await memory.recall(`${role} delivered`, 3, 3)).map(r => r.text));
      return end?.state === 'done' && envelopes.length
        ? { verdict: 'done', reason: 'done-when passed', artifacts: envelopes }
        : { verdict: 'failed', reason: `${end?.state ?? 'no end'} ${end?.reason ?? ''}`.trim(), artifacts: [] };
    };
    let st: OrganState | null = null; let board = emptyBoard(); let clock = Date.parse('2026-12-04T01:00:00.000Z');
    const brain = { declared: null, grade: null, route: 'sim-brain', family: 'sim', channel: 'native', model: 'sim:model' } as unknown as ElanBrain;
    const lines: OrganEventLine[] = [];
    const deps: LiveOrganDeps = {
      door: { async open(_need, _b, start) { const h = await start(); return 'refused' in h ? h : { body: `elan:${h.elan}`, handle: h }; }, release() { /* no lease store */ } },
      async start(req) { const elan = `elan-${req.role}`; return { elan, done: runBody(req.role, req.goal, elan) }; },
      brainOf: () => brain,
      async tick(facts, now, tdeps) { const r = await organTick(sp, st, facts, board, now, tdeps); st = r.state; board = r.board; return r; },
      emit: (l) => { lines.push(l); },
      now: () => new Date(clock += 30_000),
      sleep: (ms) => new Promise(r => setTimeout(r, Math.min(ms, 5))),
      aggregate: (i) => runAggregate({ ...i, root: join(dir, 'agg') }),
      human: { ask: (q) => ({ id: 'D-1', options: q.choices }), answer: () => ({ choice: 'approve', by: 'sim-owner' }) },
    };
    const units = [{ id: 'notes', role: 'research', goal: 'research notes on README.md' }, { id: 'brief', role: 'writer', goal: 'one-page brief' }];
    const r = await driveLiveOrgan({ spec: sp, units, maxTicks: 60, tickEveryMs: 5 }, deps);
    observed.organ = { dissolved: r.dissolved, delivered: r.delivered, package: r.aggregates.at(-1)?.outcome ?? null, elans: r.elans.length };
    if (!r.delivered) return { ok: false, reason: `the organ did not deliver from the plain folder (package ${r.aggregates.at(-1)?.outcome ?? '-'})`, observed };

    // ── 3. shelf: the organ's lines through the real Work API → the artifacts shelf ──
    const wpolicy = workCanvasPolicy();
    const daemon = join(dir, 'daemon'); mkdirSync(daemon, { recursive: true });
    const ledger = createArtifactsLedger(join(daemon, 'artifacts'), wpolicy);
    const store = createOrganEventStore({ dir: join(daemon, 'organs'), policy: wpolicy, ledger });
    const api = { authorize: () => true, store, ledger, policy: wpolicy, graphRunsDir: join(daemon, 'graph-runs') };
    // the organ's file root = the run's bodies (a plain contract dir) — the shelf serves only files under it
    const root = resolve(runs[0]!, '..');
    const post = await handleWorkCanvas(new Request(`http://sim/v1/organs/${sp.id}/events`, { method: 'POST', body: JSON.stringify({ events: lines, root, project: PROJECT, reset: true }) }), api);
    if (!post || post.status !== 200) return { ok: false, reason: `the Work API refused the organ lines: ${post?.status ?? 'unhandled'} ${post ? await post.text() : ''}`, observed };
    const shelfRes = await handleWorkCanvas(new Request(`http://sim/v1/artifacts?project=${PROJECT}`), api);
    const shelf = ((await shelfRes!.json()) as { artifacts: { title: string; path: string | null; hasFile: boolean }[] }).artifacts;
    const found = shelf.map(a => a.title).sort();
    const files = shelf.map(a => (a.hasFile ? a.path : null));
    observed.shelf = { titles: found, files: files.map(f => (f && existsSync(f) ? 'on-disk' : f)) };
    if (found.join(',') !== 'report.brief,research.notes') return { ok: false, reason: `the shelf shows ${found.join(',') || 'nothing'}`, observed };
    if (files.some(f => !f || !existsSync(f) || !readFileSync(f, 'utf8').includes('3 sources'))) return { ok: false, reason: 'a shelf artifact has no file on this host', observed };

    // ── 4. memory: the lessons stay, and the organ's memory.saved line is on its board ──
    const evRes = await handleWorkCanvas(new Request(`http://sim/v1/organs/${sp.id}/events?after=0`), api);
    const types = ((await evRes!.json()) as { events: { type: string }[] }).events.map(e => e.type);
    observed.memory = { lessons, savedLine: types.includes('memory.saved') };
    if (lessons.length < 2 || !lessons.every(l => l.includes('plain folder'))) return { ok: false, reason: `the Elan memory did not keep the lessons: ${JSON.stringify(lessons)}`, observed };
    if (!types.includes('memory.saved')) return { ok: false, reason: 'the organ board has no memory.saved line', observed };

    if (gitCalls.length) return { ok: false, reason: `git was called in a plain folder: ${gitCalls[0]}`, observed };
    return { ok: true, observed };
  } finally {
    for (const run of runs) rmSync(run, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'USER-FOLDER-NO-GIT',
  title: 'A plain (non-git) folder: the chat writes, an organ delivers, the shelf shows its artifacts, memory stays — git is never called',
  async run(ctx) {
    const r = await userFolderNoGit();
    ctx.recorder.event('user-folder-no-git.end', r.observed);
    return r.ok ? { ok: true } : { ok: false, reason: r.reason!, diff: JSON.stringify(r.observed) };
  },
}];
