// DESKTOP-COPILOT-VIEW ⊕ COPILOT-GOAL-CONDUCTOR — the daemon door the desktop copilot view uses, on top of the conductor door
// (`eln copilot run` · src/copilot/graph.ts runCopilotGoal ⊕ src/copilot/live.ts liveCopilotPorts). The view reads the SAME
// ledger the CLI and the TUI read: <stateRoot>/copilot/<run>/events.jsonl (schema v1 · src/copilot/event-schema.ts).
//
//   GET  /v1/copilot/runs                     runs on this daemon's universe, newest first (goal · folder · verdict · last seq)
//   POST /v1/copilot/runs                     {goal, dir, mode?} → starts one run in-process → 202 {run}
//   GET  /v1/copilot/runs/<run>/events?after=N  the run's events with seq > N (the view follows by seq) · active · error
//   GET  /v1/copilot/runs/<run>/preview?seq=N   the preview copy of the `artifact-landed` event N (inside the run's folder only)
//   GET  /v1/copilot/runs/<run>/preview?picture=<path>  a picture of the goal's own folder, for the page made there (never outside it)
//   POST /v1/copilot/runs/<run>/cancel        stops a run this daemon started
//   POST /v1/copilot/runs/<run>/answer        {card, note} or {card, later:true} — a question this daemon's run asks in the chat (ask-here.ts)
//   GET  /v1/copilot/practice                 the Practice tracks (graphs/policies/copilot-practice.yaml · demo-PRACTICE-SIMPLE-TRACKS)
//   POST /v1/copilot/runs {practice, dir}     seeds that track's files into the folder (never overwrites) and runs it with its checks
//   POST /v1/copilot/draft {goal, projectId?|dir?}  COPILOT-ABSORB — the conductor's clarify once, no run: {kind:'goal', doneWhen,
//                                             deliverable, questions} or {kind:'chat', why} (the entry line is a chat line)
//   POST /v1/copilot/runs {goal, projectId|dir, doneWhen, deliverable?}  runs the goal with the checks the person accepted (a preset)
// Answering a Needs-you card is the existing decision door: POST /v1/decisions/<card>/decide {choice:"a", note} — the
// conductor's live port polls that card (live.ts askHuman), so there is one answer path for the PWA, Telegram and the CLI.
//
// 세 얼굴: 관측 = every start · end · failure is a debug line (`copilot.api`) and the run's own ledger / 판단 근거 = a failed
//          start keeps its error on the run (`error` in the events answer) / 수복과 인계 = a run that died before its first
//          event still answers with its error, never a silent empty view; cancel aborts the conductor's signal.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, sep } from 'node:path';
import { debug } from '../../debug/log.js';
import { daemonFolderFromInput, folderPicture } from '../../copilot/folder.js';
import { copilotEventsPath, readCopilotEvents, type CopilotCheck, type CopilotEvent } from '../../copilot/events.js';
import { loadCopilotPractice, seedPractice, type CopilotPracticeTrack } from '../../copilot/practice.js';
import type { DraftAnswer } from '../../copilot/entry.js';
import { draftDoneWhen, noFolderWorld } from '../../copilot/entry-draft.js';
import { ASK_CARD, answerHere, askHere } from '../../copilot/ask-here.js';
import { parseCheck } from '../../copilot/goal.js';
import type { OrganEventStore } from '../../work-canvas/organ-event-store.js';
import { jsonResponse } from './json-response.js';

export const COPILOT_RUNS_PATH = '/v1/copilot/runs';
export const COPILOT_PRACTICE_PATH = '/v1/copilot/practice';
export const COPILOT_DRAFT_PATH = '/v1/copilot/draft';
const RUN_ID = /^copilot-[\w-]{1,80}$/;

export interface CopilotStartInput {
  readonly runId: string; readonly goal: string; readonly workdir: string; readonly mode: string;
  readonly preset?: { readonly doneWhen: readonly CopilotCheck[]; readonly deliverable: string };
  /** The project the goal runs for (COPILOT-ABSORB · the chat's project — the Elan stage of that chat shows the run). */
  readonly project?: string;
}

export interface CopilotRouteDeps {
  readonly authorize: (req: Request) => boolean;
  readonly stateRoot: string;
  /** Mode names the policy allows (graphs/policies/copilot-goal.yaml modes). */
  readonly modes: () => readonly string[];
  /** Runs one goal to its end (default: the live conductor). Resolves when the run ends. */
  readonly start: (input: CopilotStartInput, signal: AbortSignal) => Promise<unknown>;
  readonly newRunId?: () => string;
  /** The Practice tracks (default: graphs/policies/copilot-practice.yaml). */
  readonly practice?: () => readonly CopilotPracticeTrack[];
  /** COPILOT-ABSORB — the project's folder on this computer (null = unknown project). */
  readonly projectFolder?: (projectId: string) => string | null;
  /** COPILOT-ABSORB — the conductor's clarify once (default: the live brain on the folder, or on «no folder yet»). */
  readonly draft?: (goal: string, workdir: string | null) => Promise<DraftAnswer>;
}

/** Runs this daemon process started: abort handle ⊕ the error a run died with. */
const live = new Map<string, { controller: AbortController; error: string | null; active: boolean }>();

export function newCopilotRunId(now = new Date()): string {
  return `copilot-${now.toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** The live conductor (what `eln copilot run` runs), started inside the daemon on its own universe. */
export function liveCopilotStart(stateRoot: string): CopilotRouteDeps['start'] {
  return async (input, signal) => {
    const [{ loadCopilotPolicy }, { liveCopilotPorts }, { runCopilotGoal }] = await Promise.all([
      import('../../copilot/goal.js'), import('../../copilot/live.js'), import('../../copilot/graph.js')]);
    const policy = loadCopilotPolicy();
    // COPILOT-ABSORB ④ — the machine's profile (elan-captain.yaml): a Codex-only machine thinks with the captain's codex routes and
    // hands parts to the Codex body only; any other machine runs as before
    const { profiled, profile } = await liveCopilotProfiled({ goal: input.goal, workdir: input.workdir, mode: input.mode, ...(input.preset ? { preset: input.preset } : {}), ...(input.project ? { project: input.project } : {}) },
      liveCopilotPorts({ policy, stateRoot, signal, askHere: askHere(input.runId) }), policy.clarify, signal);
    debug.log('copilot.api', 'profile', { run: input.runId, profile: profile.profile, captain: profile.captainRoutes, bodies: profile.bodies });
    // COPILOT-ABSORB ② — the run is one Elan organ: its lines go to the daemon's organ store (the chat's Elan stage · Work view).
    const onEvent = await copilotOrganSink(stateRoot, input);
    return runCopilotGoal(profiled.input, profiled.ports, { stateRoot, runId: input.runId, signal, onEvent });
  };
}

/** The live profile: configured providers (user config) ⊕ installed body CLIs (ports.present) → elan-captain.yaml profile. */
async function liveCopilotProfiled(input: import('../../copilot/graph.js').CopilotGoalInput, ports: import('../../copilot/graph.js').CopilotPorts, clarify: { readonly maxTokens: number; readonly timeoutMs: number }, signal: AbortSignal) {
  const [prof, cd, { catalogRoute }, { liveRoleLlmDeps }, uc] = await Promise.all([
    import('../../copilot/profile.js'), import('../../kit/elan-organ/captain-decompose.js'), import('../../kit/resource-facts/llm-catalog.js'),
    import('../../loop-agent/role-llm.js'), import('../../user-config.js')]);
  const cfg = uc.getUserConfig() as { llm?: { provider?: string }; providers?: Record<string, unknown> };
  const configuredProviders = [...new Set([cfg.llm?.provider ?? '', ...Object.keys(cfg.providers ?? {})].filter(Boolean))];
  let installedBodies: import('../../copilot/event-schema.js').CopilotBodyId[] = [];
  try { installedBodies = ports.present ? [...await ports.present()] : []; } catch { installedBodies = []; }
  const profile = prof.copilotProfile({ configuredProviders, installedBodies }, cd.loadCaptainPolicy(), cd.pickProfile);
  const deps = liveRoleLlmDeps();
  const profiled = prof.applyCopilotProfile(input, ports, profile, {
    route: (name) => catalogRoute(name),
    provider: (name, model) => deps.provider(name, model),
    complete: (provider, model, system, user) => deps.stream([{ role: 'system', content: system }, { role: 'user', content: user }],
      { provider, model, maxTokens: clarify.maxTokens, timeoutMs: clarify.timeoutMs, signal, usageRole: 'coordinator', usageSite: 'copilot-goal' }),
  });
  return { profiled, profile };
}

/** COPILOT-ABSORB ② — copilot events → organ-event@1 lines in the daemon's organ store (organ id = run id · project = the chat's).
 *  A failed append is logged; the run never stops for its view. */
export async function copilotOrganSink(stateRoot: string, input: Pick<CopilotStartInput, 'runId' | 'workdir' | 'project'>,
  store?: Pick<OrganEventStore, 'append'>): Promise<(e: CopilotEvent) => void> {
  const [{ organLinesOf, newOrganBridgeMemo }, runtime] = await Promise.all([
    import('../../copilot/organ-bridge.js'),
    store ? Promise.resolve(null) : import('../../work-canvas/index.js').then((m) => m.workCanvasRuntime(stateRoot)),
  ]);
  const sink = store ?? runtime!.store;
  const memo = newOrganBridgeMemo();
  let first = true;
  // lines not written yet, in order: a refused or throwing append keeps them and the next copilot line sends them first, so no
  // organ line (the checklist, a verify round, the end) is ever lost while the store comes back — and none is written twice
  let waiting: Record<string, unknown>[] = [];
  return (e) => {
    const batch = [...waiting, ...organLinesOf(e, memo)];
    if (!batch.length) return;
    // the organ is tied to the project and the run's folder by the first append that SUCCEEDS
    try {
      const r = sink.append(input.runId, batch, first ? { root: input.workdir, project: input.project ?? null, reset: true } : {});
      if ('error' in r) { waiting = batch; debug.log('copilot.api', 'organ-append-failed', { run: input.runId, type: e.type, waiting: batch.length, error: r.error }); return; }
      first = false;
      waiting = [];
    } catch (error) {
      waiting = batch;
      debug.log('copilot.api', 'organ-append-failed', { run: input.runId, type: e.type, waiting: batch.length, error: error instanceof Error ? error.message : String(error) });
    }
  };
}

/** The live draft: the conductor's own brain port and world receptors (copilot/live.ts), no run, no events. */
export function liveCopilotDraft(stateRoot: string): NonNullable<CopilotRouteDeps['draft']> {
  return async (goal, workdir) => {
    const [{ loadCopilotPolicy }, { liveCopilotPorts }, { ownDrawings }] = await Promise.all([import('../../copilot/goal.js'), import('../../copilot/live.js'), import('../../design/design-change-tool.js')]);
    const policy = loadCopilotPolicy();
    const ports = liveCopilotPorts({ policy, stateRoot, signal: new AbortController().signal });
    return draftDoneWhen(goal, { policy, llm: ports.llm, world: workdir ? ports.world(workdir) : noFolderWorld(), drawings: ownDrawings });
  };
}

function runSummary(stateRoot: string, run: string) {
  const events = readCopilotEvents(copilotEventsPath(stateRoot, run));
  const goal = events.find((e) => e.type === 'goal');
  const done = [...events].reverse().find((e) => e.type === 'done');
  const state = live.get(run);
  return {
    run,
    goal: goal?.type === 'goal' ? goal.goal : null,
    workdir: goal?.type === 'goal' ? goal.workdir : null,
    mode: goal?.type === 'goal' ? goal.mode : null,
    project: goal?.type === 'goal' ? goal.project ?? null : null,
    startedAt: events[0]?.at ?? null,
    verdict: done?.type === 'done' ? done.verdict : null,
    lastSeq: events.at(-1)?.seq ?? 0,
    active: state?.active ?? false,
    error: state?.error ?? null,
  };
}

function inside(root: string, path: string): boolean {
  try {
    const r = realpathSync(root);
    const p = realpathSync(path);
    return p === r || p.startsWith(r + sep);
  } catch { return false; }
}

async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await req.json() as unknown;
    return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null;
  } catch { return null; }
}

export async function handleCopilot(req: Request, deps: CopilotRouteDeps): Promise<Response> {
  if (!deps.authorize(req)) return jsonResponse({ error: 'unauthorized' }, 401);
  const url = new URL(req.url);
  const { pathname } = url;
  const root = join(deps.stateRoot, 'copilot');

  if (pathname === COPILOT_RUNS_PATH && req.method === 'GET') {
    const runs = existsSync(root)
      ? readdirSync(root).filter((name) => RUN_ID.test(name) && existsSync(copilotEventsPath(deps.stateRoot, name)))
      : [];
    for (const run of live.keys()) if (!runs.includes(run)) runs.push(run);
    const rows = runs.map((run) => runSummary(deps.stateRoot, run))
      .sort((a, b) => (b.startedAt ?? '￿').localeCompare(a.startedAt ?? '￿'));
    return jsonResponse({ runs: rows });
  }

  if (pathname === COPILOT_PRACTICE_PATH && req.method === 'GET') {
    const tracks = (deps.practice ?? loadCopilotPractice)().map((t) => ({
      id: t.id, track: t.track, label: t.label, minutes: t.minutes, goal: t.goal, deliverable: t.deliverable,
      seed: Object.keys(t.seed), checks: t.doneWhen.length,
    }));
    return jsonResponse({ tracks });
  }

  if (pathname === COPILOT_DRAFT_PATH && req.method === 'POST') {
    const body = await readBody(req);
    const goal = typeof body?.goal === 'string' ? body.goal.trim() : '';
    if (!goal) return jsonResponse({ error: 'goal-required', message: 'Type a goal first.' }, 400);
    const projectId = typeof body?.projectId === 'string' ? body.projectId : '';
    const typed = typeof body?.dir === 'string' && body.dir ? daemonFolderFromInput(body.dir) : '';
    const folder = projectId ? deps.projectFolder?.(projectId) ?? null : typed || null;
    const workdir = folder && isAbsolute(folder) && existsSync(folder) ? folder : null;
    if (!deps.draft) return jsonResponse({ error: 'not-implemented' }, 501);
    const answer = await deps.draft(goal, workdir);
    debug.log('copilot.api', 'draft', { kind: answer.kind, checks: answer.kind === 'goal' ? answer.doneWhen.length : 0, folder: workdir !== null, ...(answer.kind === 'chat' ? { why: answer.why } : {}) });
    return jsonResponse(answer);
  }

  if (pathname === COPILOT_RUNS_PATH && req.method === 'POST') {
    const body = await readBody(req);
    const projectId = typeof body?.projectId === 'string' ? body.projectId : '';
    const practiceId = typeof body?.practice === 'string' ? body.practice : '';
    const track = practiceId ? (deps.practice ?? loadCopilotPractice)().find((t) => t.id === practiceId) ?? null : null;
    if (practiceId && !track) return jsonResponse({ error: 'unknown-practice', message: `No practice goal named ${practiceId}.` }, 400);
    const goal = track ? track.goal : typeof body?.goal === 'string' ? body.goal.trim() : '';
    // a Windows path typed into the goal box (C:\… · \\wsl.localhost\…) is the same folder seen from the WSL daemon
    const dir = projectId ? deps.projectFolder?.(projectId) ?? '' : typeof body?.dir === 'string' ? daemonFolderFromInput(body.dir) : '';
    const mode = typeof body?.mode === 'string' && body.mode ? body.mode : 'auto';
    if (!goal) return jsonResponse({ error: 'goal-required', message: 'Type a goal first.' }, 400);
    if (projectId && !dir) return jsonResponse({ error: 'project-folder-unknown', message: 'This project has no folder on this computer. Open its folder first.' }, 404);
    if (!dir || !isAbsolute(dir)) return jsonResponse({ error: 'folder-required', message: 'Choose the folder the goal works in.' }, 400);
    let workdir: string;
    try {
      workdir = realpathSync(dir);
      if (!statSync(workdir).isDirectory()) throw new Error('not a folder');
    } catch { return jsonResponse({ error: 'folder-not-found', message: `${dir} is not a folder on this computer.` }, 404); }
    if (!deps.modes().includes(mode)) return jsonResponse({ error: 'unknown-mode', modes: deps.modes() }, 400);
    let preset: CopilotStartInput['preset'];
    if (track) {
      try {
        const seeded = seedPractice(track, workdir);
        debug.log('copilot.api', 'practice-seeded', { practice: track.id, workdir, ...seeded });
      } catch (error) {
        return jsonResponse({ error: 'practice-seed-failed', message: `The practice files could not be written in ${dir}: ${error instanceof Error ? error.message : String(error)}` }, 409);
      }
      preset = { doneWhen: track.doneWhen, deliverable: track.deliverable };
    } else if (Array.isArray(body?.doneWhen)) {
      // COPILOT-ABSORB — the checks the person accepted on the draft (⏎): the conductor takes them as is (no second ask).
      const checks = body.doneWhen.map((c, i) => parseCheck(c, i));
      if (!checks.length || checks.some((c) => c === null)) return jsonResponse({ error: 'bad-checks', message: 'The checks could not be read. Draft them again.' }, 400);
      preset = { doneWhen: checks as CopilotCheck[], deliverable: typeof body.deliverable === 'string' ? body.deliverable : '' };
    }
    const runId = (deps.newRunId ?? newCopilotRunId)();
    const controller = new AbortController();
    const state = { controller, error: null as string | null, active: true };
    live.set(runId, state);
    debug.log('copilot.api', 'start', { run: runId, mode, workdir, project: projectId || null, accepted: preset ? preset.doneWhen.length : 0 });
    void deps.start({ runId, goal, workdir, mode, ...(preset ? { preset } : {}), ...(projectId ? { project: projectId } : {}) }, controller.signal)
      .then(() => { debug.log('copilot.api', 'end', { run: runId }); })
      .catch((error: unknown) => {
        state.error = error instanceof Error ? error.message : String(error);
        debug.log('copilot.api', 'failed', { run: runId, error: state.error });
      })
      .finally(() => { state.active = false; });
    return jsonResponse({ run: runId }, 202);
  }

  const m = /^\/v1\/copilot\/runs\/([^/]+)\/(events|preview|cancel|answer)$/.exec(pathname);
  if (!m) return jsonResponse({ error: 'not-found' }, 404);
  const run = decodeURIComponent(m[1]!);
  if (!RUN_ID.test(run)) return jsonResponse({ error: 'bad-run' }, 400);
  const path = copilotEventsPath(deps.stateRoot, run);
  const state = live.get(run);

  if (m[2] === 'cancel' && req.method === 'POST') {
    if (!state?.active) return jsonResponse({ error: 'not-running' }, 409);
    state.controller.abort();
    debug.log('copilot.api', 'cancel', { run });
    return jsonResponse({ cancelled: true });
  }
  if (m[2] === 'answer' && req.method === 'POST') {
    const body = await readBody(req);
    const card = typeof body?.card === 'string' ? body.card : '';
    const note = typeof body?.note === 'string' ? body.note.trim() : '';
    const later = body?.later === true;
    if (ASK_CARD.exec(card)?.[1] !== run) return jsonResponse({ error: 'bad-card' }, 400);
    if (!later && (!note || note.length > (await import('../../copilot/goal.js')).loadCopilotPolicy().human.answerMaxChars)) return jsonResponse({ error: 'answer-required', message: 'Type an answer first.' }, 400);
    if (!answerHere(card, later ? null : note)) return jsonResponse({ error: 'not-asking' }, 409);
    debug.log('copilot.api', 'answered', { run, card, later });
    return jsonResponse({ ok: true });
  }
  if (req.method !== 'GET') return jsonResponse({ error: 'method-not-allowed' }, 405);
  if (!existsSync(path) && !state) return jsonResponse({ error: 'run-not-found' }, 404);
  const events: CopilotEvent[] = readCopilotEvents(path);

  if (m[2] === 'events') {
    const after = Number(url.searchParams.get('after') ?? '0');
    const from = Number.isFinite(after) && after > 0 ? after : 0;
    return jsonResponse({ run, events: events.filter((e) => e.seq > from), active: state?.active ?? false, error: state?.error ?? null });
  }

  const picture = url.searchParams.get('picture');
  if (m[2] === 'preview' && picture !== null) {
    const goal = events.find((e) => e.type === 'goal');
    const { loadCopilotPolicy } = await import('../../copilot/goal.js');
    const found = goal?.type === 'goal' ? folderPicture(goal.workdir, picture, loadCopilotPolicy().drive.pictureMaxBytes) : null;
    if (!found) return jsonResponse({ error: 'no-preview' }, 404);
    return new Response(new Uint8Array(found.bytes), { status: 200, headers: { 'content-type': found.mime, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'access-control-allow-origin': '*' } });
  }

  // preview: only the copy the conductor made for that event, and only inside this run's folder
  const seq = Number(url.searchParams.get('seq'));
  const landed = events.find((e) => e.seq === seq);
  if (!landed || landed.type !== 'artifact-landed' || !landed.artifact.preview) return jsonResponse({ error: 'no-preview' }, 404);
  const preview = landed.artifact.preview;
  if (!inside(join(root, run), preview)) return jsonResponse({ error: 'no-preview' }, 404);
  const bytes = readFileSync(preview);
  const mime = landed.artifact.mime || 'application/octet-stream';
  return new Response(bytes, {
    status: 200,
    headers: { 'content-type': /^text\/|json|xml|javascript/.test(mime) ? `${mime}; charset=utf-8` : mime, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'access-control-allow-origin': '*' },
  });
}

/** Test seam: forget runs started in this process. */
export function __resetCopilotRunsForTest(): void { live.clear(); }
