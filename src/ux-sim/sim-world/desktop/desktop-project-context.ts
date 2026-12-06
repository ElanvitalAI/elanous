// DESKTOP-PROJECT-CONTEXT (대표 12-06 19:0x «프로젝트 기능도 완성하고, 그 프로젝트 안에 맥락 자료를 넣어 두고» · DESKTOP-SHELL-REDESIGN
// §5h) — sim scene over the REAL daemon routes (POST /v1/projects · POST/GET /v1/projects/:id/context[/files]), the REAL turn
// builder functions (src/project/session-context.ts resolveSessionProjectContext ⊕ resolveSessionProjectKnowledge — what every
// chat turn calls), the REAL project-context receptor and the REAL live-organ driver (src/kit/elan-organ/live.ts) with the
// receptor the live wiring hands it. The model is a deterministic stub (it answers from the passages it was given); the Elans are
// scripted. No hint is written by hand anywhere — the context reaches the chat and the organ only through the receptor.
// Done-when: a project made by name · three files dropped into its context folder → the Project screen lists them (⊕ CONTEXT-INDEX.md).
// Done-when: a question in that project's chat → the turn carries CONTEXT-INDEX.md and the passages · the stub answer cites the
//            context file · the conversation's evidence rows say «Read: CONTEXT-INDEX.md» · «Read: context/booth-brief.md».
// Done-when: an Elan organ working in the project's folder reads the same context — one `context.read` organ event (after it convenes, before its first Elan starts) with the same
//            «Read: …» lines · the Project screen shows the organ's read next to the chat's.
// Done-when: the Elan the organ starts gets the context itself (instruction text ⊕ the brief's words) — live-wiring's real start
//            (templateElanStart) with only openTemplateElan stubbed.
// Done-when: a dropped file with a name already there is refused (409, kept) · a file put straight into the folder is cited once
//            by the next conversation's first turn (text files are indexed in the read itself) · removed again = no longer cited.
// Done-when: a chat with no project and an organ outside any project read nothing (no evidence rows).
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { createSession } from '../../../session/index.js';
import { resolveSessionProjectContext, resolveSessionProjectKnowledge } from '../../../project/session-context.js';
import { getProjectKnowledge } from '../../../project/project-knowledge.js';
import { organProjectContext } from '../../../project/project-context.js';
import { createProjectByName } from '../../../../apps/pwa/src/lib/new-project.js';
import { shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import { elanBrain, parseBrainFamilies, type BrainFamilies } from '../../../kit/elan-organ/brain.js';
import { driveLiveOrgan, type LiveOrganDeps } from '../../../kit/elan-organ/live.js';
import { organContextReading, templateElanStart } from '../../../kit/elan-organ/live-wiring.js';
import type { ElanRequest } from '../../../loop-agent/v5/elan-life.js';
import { parseOrganSpec, withVerbCalls } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick, type OrganState } from '../../../kit/elan-organ/tick.js';
import type { LoopVoicePolicy } from '../../../loop-agent/role-llm.js';
import type { SimWorldScenario } from '../types.js';

const OWNER = 'sim-owner';
const T0 = Date.parse('2026-12-07T09:00:00.000Z');

const FILES: ReadonlyArray<readonly [string, string]> = [
  ['booth-brief.md', '# Booth brief\n\nThe booth footprint is 6 m by 3 m, open on two sides. The main colour is teal; the accent is sand.\n'],
  ['budget.md', '# Budget\n\nThe total budget is 18,000,000 KRW: build 11,000,000 · print 2,500,000 · staff 4,500,000.\n'],
  ['vendors.md', '# Vendors\n\nCarpentry: Hanul Works. Large-format print: Daon Print. Lighting is rented from the venue.\n'],
];

const ORGAN = `
apiVersion: elanous/elan-organ@1
id: booth-studio
title: Booth studio
goal: booth design concept with footprint and colour
level: live
priority: $policies.one
members:
  - { role: convener, kind: resident, agent: dsp, duty: d }
  - { role: doctor, kind: resident, agent: run-doctor, duty: d }
  - { role: design, kind: task, template: booth-designer, isolation: none, max: $policies.one, brain: claude-acp, duty: d }
form: { source: rfp-intake, units_at_least: $policies.one, window_min: $policies.window }
dissolve: { when_all_done: true, on_budget_exhausted: true, idle_min: $policies.idle }
budget: { elan_runs_max: $policies.runs, wall_min: $policies.wall }
members_fresh_min: $policies.fresh
captain: { order: [convener, design, doctor] }
verbs:
  - { verb: make }
signals: { topics: [organ.formed], subscribers: [convener] }
supervisor: { ref: captain, arg: { max_edits: $policies.one, allowed_kinds: [agent], authority: [repair] } }
contract:
  kpis: [{ name: organ_backlog, at_most: $policies.zero }]
  organs: { organ_backlog: [split, resplit] }
policies: { one: 1, window: 120, idle: 60, runs: 4, wall: 600, fresh: 30, zero: 0 }
`;
const POLICY: LoopVoicePolicy = { steps: ['route:claude-acp'], grades: {}, agents: {}, condition: { fullAt: null, maxAgeMin: null } };
const FAMILIES = parseBrainFamilies(`
apiVersion: elanous/elan-organ-brains@1
families:
  claude: { family: 'acp:claude', channel: acp, prefix: 'claude:' }
`).families as BrainFamilies;

/** The deterministic stub model: it answers with the citation labels of the passages its system prompt carried. */
function stubAnswer(systemPrompt: string): string {
  const cited = systemPrompt.split('\n').filter((line) => line.startsWith('[') && line.includes('] ')).map((line) => line.slice(line.indexOf('] ') + 2));
  return cited.length ? `From the project files: ${cited.join(' · ')}.` : 'The project files do not say.';
}

/** A live organ over scripted Elans, with the receptor read the live wiring hands it (live-wiring.ts organContextReading). */
async function runOrgan(cwd: string): Promise<{ events: Array<Record<string, unknown>>; goals: string[] }> {
  const opened: ElanRequest[] = [];
  const parsed = parseOrganSpec(ORGAN);
  if (!parsed.spec) throw new Error(parsed.errors.join(' · '));
  const spec = withVerbCalls(parsed.spec, shippedVerbCatalog().catalog);
  let state: OrganState | null = null; let board = emptyBoard(); let clock = 0;
  const deps: LiveOrganDeps = {
    door: { async open(_need, _brain, start) { const h = await start(); return 'refused' in h ? h : { body: `elan:${h.elan}`, handle: h }; }, release() { /* scripted door */ } },
    // live-wiring's real start, with only openTemplateElan stubbed: the request it builds is exactly what an Elan starts with
    start: templateElanStart(async (_template, req) => {
      opened.push(req);
      const done = new Promise<{ verdict: 'done'; reason: string }>((resolveEnd) => setTimeout(() => resolveEnd({ verdict: 'done', reason: 'done-when passed' }), 5));
      return { handle: { id: `elan-booth-designer-${opened.length}`, stop: () => undefined, done } as never, close: () => undefined };
    }, `organ:${spec.id}`, cwd, () => undefined),
    brainOf: (need) => elanBrain({ member: need.brain, agent: need.template ?? 'x' }, POLICY, (id) => (id === 'claude-acp' ? { provider: 'claude', modelId: 'opus' } : null), FAMILIES),
    async tick(facts, now, tdeps) { const r = await organTick(spec, state, facts, board, now, tdeps); state = r.state; board = r.board; return r; },
    context: () => organContextReading(cwd, spec.goal, spec.id),
    emit: () => undefined,
    now: () => new Date(T0 + (clock++) * 30_000),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
  const r = await driveLiveOrgan({ spec, units: [{ id: 'concept', role: 'design', goal: 'booth concept' }], maxTicks: 30, tickEveryMs: 20 }, deps);
  // the goal each Elan starts with = what live-wiring's start hands openTemplateElan
  return { events: r.events.map((e) => ({ ...e })), goals: opened.map((q) => q.goal) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-PROJECT-CONTEXT',
  title: 'A project carries its context: dropped context files reach the chat and the Elan organ through one receptor, with «Read:» evidence',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const home = join(realpathSync(ctx.universeRoot), 'home');
    const config = join(ctx.universeRoot, 'config');
    const sessions = join(ctx.universeRoot, 'sessions');
    for (const dir of [home, config, sessions]) mkdirSync(dir, { recursive: true });
    const saved = { session: process.env.ELANOUS_SESSION_ROOT, state: process.env.ELANOUS_STATE_DIR };
    process.env.ELANOUS_SESSION_ROOT = sessions;
    process.env.ELANOUS_STATE_DIR = join(ctx.universeRoot, 'state');
    setElanousConfigDir(config);
    const client = {
      async fetchResponse(path: string, init?: RequestInit): Promise<Response> {
        const headers = new Headers(init?.headers);
        headers.set('authorization', `Bearer ${OWNER}`);
        const res = await routeRequest(new Request(`http://nexus.sim${path}`, { ...init, headers }),
          { metaApi: { bearerToken: OWNER, noAuth: false }, projectFolderRoots: [home] } as NexusHttpServerOpts, {} as never, null, createDevProxyRuntimeRef());
        return res ?? new Response(null, { status: 404 });
      },
    };
    type ContextView = { files: Array<{ file: string; kind: string }>; reads: Array<{ by: string; ref: string; evidence: string[] }> };
    const contextOf = async (id: string, session?: string): Promise<ContextView> =>
      (await (await client.fetchResponse(`/v1/projects/${id}/context${session ? `?session=${encodeURIComponent(session)}` : ''}`)).json()) as ContextView;
    try {
      // 1 · a project, its index file and three dropped context files.
      const made = await createProjectByName(client, 'Booth sample');
      if (!made.ok) throw new Error(`project not made: ${made.message}`);
      const project = made.project;
      const folder = project.primaryFolder!;
      writeFileSync(join(folder, 'CONTEXT-INDEX.md'), '# Context index\n\nAnswer from context/ first. Cite the file you used.\n');
      const added: string[] = [];
      for (const [name, text] of FILES) {
        const res = await client.fetchResponse(`/v1/projects/${project.id}/context/files`, { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name, contentBase64: Buffer.from(text, 'utf8').toString('base64') }) });
        added.push(`${res.status} ${((await res.json()) as { file?: string }).file ?? '-'}`);
      }
      check('three files dropped go into the context folder', added, ['201 context/booth-brief.md', '201 context/budget.md', '201 context/vendors.md']);
      check('the Project screen lists the context', (await contextOf(project.id)).files.map((f) => `${f.kind}:${f.file}`),
        ['instructions:CONTEXT-INDEX.md', 'context:context/booth-brief.md', 'context:context/budget.md', 'context:context/vendors.md']);

      // 2 · a question in the project's chat — the turn is built by the same two functions the daemon calls.
      const chat = createSession({ title: 'Booth questions', origin: 'pwa', projectId: project.id }, sessions);
      const question = 'What is the booth footprint and the main colour?';
      const turn = resolveSessionProjectContext(chat.id);
      const passages = resolveSessionProjectKnowledge(chat.id, question);
      check('the turn carries the index file as instructions', (turn?.instructions ?? '').includes('Answer from context/ first.'), true);
      const answer = stubAnswer([turn?.instructions, passages].filter(Boolean).join('\n\n'));
      check('the answer cites the context file first', answer.startsWith('From the project files: context/booth-brief.md'), true);
      const chatReads = (await contextOf(project.id, chat.id)).reads;
      check('the chat turn left «Read:» evidence', chatReads.map((r) => [r.by, r.evidence.slice(0, 2)]),
        [['chat', ['Read: CONTEXT-INDEX.md', 'Read: context/booth-brief.md']]]);

      // 3 · an Elan organ working in the project's folder reads the same context through the receptor.
      const { events, goals } = await runOrgan(join(folder, 'context'));
      check('the Elan the organ starts gets the context itself (the brief\'s words), not only file names', {
        elans: goals.length, index: goals[0]?.includes('Answer from context/ first.') ?? false, brief: goals[0]?.includes('6 m by 3 m') ?? false,
      }, { elans: 1, index: true, brief: true });
      const read = events.filter((e) => e.type === 'context.read');
      const at = (type: string): number => events.findIndex((e) => e.type === type);
      check('the organ reads the project context once, after it convenes and before its first Elan starts', {
        afterConvene: at('context.read') > at('goal.received'), beforeStart: at('context.read') < at('node.started'),
        reads: read.length, project: read[0]?.project, first: (read[0]?.files as string[] | undefined)?.slice(0, 2),
      }, { afterConvene: true, beforeStart: true, reads: 1, project: project.id, first: ['CONTEXT-INDEX.md', 'context/booth-brief.md'] });
      check('the organ event says what it read', String(read[0]?.say ?? '').startsWith('The organ reads the Booth sample project\'s context — Read: CONTEXT-INDEX.md · Read: context/booth-brief.md'), true);
      const all = (await contextOf(project.id)).reads;
      check('the Project screen shows the organ read next to the chat read', all.map((r) => `${r.by}:${r.ref}`), ['organ:booth-studio', `chat:${chat.id}`]);

      // 4 · a second file with the same name is refused (never overwritten) · a file put straight into the folder is found
      //     once the Project screen opens (it indexes the folder).
      const dup = await client.fetchResponse(`/v1/projects/${project.id}/context/files`, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'budget.md', contentBase64: Buffer.from('other', 'utf8').toString('base64') }) });
      check('the same name again is refused, the file is kept as it was', { status: dup.status, error: ((await dup.json()) as { error?: string }).error,
        kept: readFileSync(join(folder, 'context', 'budget.md'), 'utf8') === FILES[1]![1] },
        { status: 409, error: 'context/budget.md is already in this project. Rename the file or remove the old one first.', kept: true });
      writeFileSync(join(folder, 'context', 'schedule.md'), '# Schedule\n\nLoad-in is on the morning of the opening day; the teardown crew arrives at 18:00 on the last day.\n');
      const fresh = createSession({ title: 'Schedule', origin: 'pwa', projectId: project.id }, sessions);
      const later = resolveSessionProjectKnowledge(fresh.id, 'When is the teardown crew arriving?') ?? '';
      check('a file put straight into the folder is cited by the very next first turn (no screen opened)', stubAnswer(later).startsWith('From the project files: context/schedule.md'), true);
      rmSync(join(folder, 'context', 'schedule.md'));
      const gone = resolveSessionProjectKnowledge(fresh.id, 'When is the teardown crew arriving?') ?? '';
      check('a file removed from the folder is no longer cited by the next turn', stubAnswer(gone).includes('context/schedule.md'), false);

      // 5 · outside a project nothing is read.
      const loose = createSession({ title: 'No project', origin: 'pwa' }, sessions);
      const outside = join(home, 'elsewhere');
      mkdirSync(outside, { recursive: true });
      check('no project: no passages · an organ outside any project reads nothing', {
        chat: resolveSessionProjectKnowledge(loose.id, question) ?? null, organ: organProjectContext(outside, 'booth', 'stray'), rows: (await contextOf(project.id)).reads.length,
      }, { chat: null, organ: null, rows: 4 });
    } finally {
      getProjectKnowledge().close();
      resetElanousConfigDir();
      for (const [key, value] of [['ELANOUS_SESSION_ROOT', saved.session], ['ELANOUS_STATE_DIR', saved.state]] as const) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }

    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
