// DESKTOP-COPILOT-VIEW — the daemon copilot door over a real conductor run (sim brain and bodies, real graph, real folder ports,
// real events.jsonl): start → follow by seq → preview copy → list → cancel; a start that dies keeps its error.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copilotEventProblems, type CopilotEvent } from '../../copilot/events.js';
import { loadCopilotPolicy } from '../../copilot/goal.js';
import { runCopilotGoal } from '../../copilot/graph.js';
import { loadCopilotPractice } from '../../copilot/practice.js';
import { SIM_GOALS, createSimWorld } from '../../ux-sim/sim-world/copilot/copilot-world.js';
import { __resetCopilotRunsForTest, handleCopilot, type CopilotRouteDeps } from './copilot-route.js';

const roots: string[] = [];
afterEach(() => { __resetCopilotRunsForTest(); for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

function setup(start?: CopilotRouteDeps['start']) {
  const root = mkdtempSync(join(tmpdir(), 'copilot-route-'));
  roots.push(root);
  const policy = loadCopilotPolicy();
  const goal = SIM_GOALS[2]!;
  const world = createSimWorld(root, goal, policy, { flaws: { 'G3:p1:elanous': [1] } });
  const stateRoot = join(root, 'state');
  let n = 0;
  const deps: CopilotRouteDeps = {
    authorize: (req) => req.headers.get('authorization') === 'Bearer t',
    stateRoot,
    modes: () => Object.keys(policy.modes),
    projectFolder: (id) => (id === 'bakery' ? world.dir : null),
    newRunId: () => `copilot-test-${++n}`,
    start: start ?? ((input, signal) => runCopilotGoal({ goal: input.goal, workdir: input.workdir, mode: input.mode, ...(input.project ? { project: input.project } : {}) }, world.ports, { stateRoot, runId: input.runId, signal })),
  };
  const call = (path: string, init: RequestInit = {}) => handleCopilot(new Request(`http://d${path}`, { ...init, headers: { authorization: 'Bearer t', 'content-type': 'application/json' } }), deps);
  return { root, world, goal, deps, call };
}

async function until(call: (p: string) => Promise<Response>, run: string): Promise<{ events: CopilotEvent[]; active: boolean; error: string | null }> {
  for (let i = 0; i < 400; i++) {
    const body = await (await call(`/v1/copilot/runs/${run}/events`)).json() as { events: CopilotEvent[]; active: boolean; error: string | null };
    if (!body.active) return body;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('run did not end');
}

describe('copilot daemon door', () => {
  test('refuses without the daemon token', async () => {
    const { deps } = setup();
    const res = await handleCopilot(new Request('http://d/v1/copilot/runs'), deps);
    expect(res.status).toBe(401);
  });

  test('a goal needs a goal, an existing absolute folder and a known mode', async () => {
    const { call, world } = setup();
    expect((await call('/v1/copilot/runs', { method: 'POST', body: JSON.stringify({ goal: '', dir: world.dir }) })).status).toBe(400);
    expect((await call('/v1/copilot/runs', { method: 'POST', body: JSON.stringify({ goal: 'x', dir: 'relative/dir' }) })).status).toBe(400);
    expect((await call('/v1/copilot/runs', { method: 'POST', body: JSON.stringify({ goal: 'x', dir: join(world.dir, 'nope') }) })).status).toBe(404);
    expect((await call('/v1/copilot/runs', { method: 'POST', body: JSON.stringify({ goal: 'x', dir: world.dir, mode: 'turbo' }) })).status).toBe(400);
  });

  test('start → follow by seq → preview copy → listed done', async () => {
    const { call, world, goal } = setup();
    const started = await call('/v1/copilot/runs', { method: 'POST', body: JSON.stringify({ goal: goal.goal, dir: world.dir, mode: 'elanous' }) });
    expect(started.status).toBe(202);
    const { run } = await started.json() as { run: string };
    expect(run).toBe('copilot-test-1');
    const end = await until(call, run);
    expect(end.error).toBeNull();
    expect(end.events.flatMap((e) => copilotEventProblems(e))).toEqual([]);
    expect(end.events[0]?.type).toBe('goal');
    expect(end.events.at(-1)?.type).toBe('done');
    const last = end.events.at(-1)!.seq;
    const after = await (await call(`/v1/copilot/runs/${run}/events?after=${last - 1}`)).json() as { events: CopilotEvent[] };
    expect(after.events.map((e) => e.seq)).toEqual([last]);

    const landed = end.events.filter((e) => e.type === 'artifact-landed');
    const preview = await call(`/v1/copilot/runs/${run}/preview?seq=${landed.at(-1)!.seq}`);
    expect(preview.status).toBe(200);
    expect(preview.headers.get('content-type')).toContain('charset=utf-8');
    expect(await preview.text()).toContain('def ');
    expect((await call(`/v1/copilot/runs/${run}/preview?seq=1`)).status).toBe(404);

    const list = await (await call('/v1/copilot/runs')).json() as { runs: { run: string; verdict: string | null; goal: string | null; active: boolean }[] };
    expect(list.runs.map((r) => [r.run, r.verdict, r.goal, r.active])).toEqual([[run, 'done', goal.goal, false]]);
    expect((await call(`/v1/copilot/runs/${run}/cancel`, { method: 'POST' })).status).toBe(409);
  });

  test('the run list names the project the goal was started for, also after a restart', async () => {
    const { call, goal } = setup();
    const { run } = await (await call('/v1/copilot/runs', { method: 'POST', body: JSON.stringify({ goal: goal.goal, projectId: 'bakery', mode: 'elanous' }) })).json() as { run: string };
    expect((await until(call, run)).error).toBeNull();
    const { runs } = await (await call('/v1/copilot/runs')).json() as { runs: { run: string; project: string | null }[] };
    expect(runs.find((r) => r.run === run)?.project).toBe('bakery');
  });

  test('a preview path outside the run folder is never served', async () => {
    const { call, root, deps } = setup();
    const outside = join(root, 'secret.txt');
    writeFileSync(outside, 'secret');
    const runDir = join(deps.stateRoot, 'copilot', 'copilot-evil');
    mkdirSync(join(runDir, 'preview'), { recursive: true });
    symlinkSync(outside, join(runDir, 'preview', 'link.txt'));
    const at = new Date().toISOString();
    writeFileSync(join(runDir, 'events.jsonl'), [
      { v: 1, seq: 1, at, run: 'copilot-evil', type: 'artifact-landed', part: 'p1', body: 'elanous', artifact: { path: 'a.txt', bytes: 6, sha256: 'x', preview: outside, mime: 'text/plain' } },
      { v: 1, seq: 2, at, run: 'copilot-evil', type: 'artifact-landed', part: 'p1', body: 'elanous', artifact: { path: 'b.txt', bytes: 6, sha256: 'x', preview: join(runDir, 'preview', 'link.txt'), mime: 'text/plain' } },
    ].map((e) => JSON.stringify(e)).join('\n') + '\n');
    expect((await call('/v1/copilot/runs/copilot-evil/preview?seq=1')).status).toBe(404);
    expect((await call('/v1/copilot/runs/copilot-evil/preview?seq=2')).status).toBe(404);
  });

  test('the page may show a picture of its own folder; another kind of file, or anything outside the folder, is refused', async () => {
    const { call, root, deps } = setup();
    const dir = join(root, 'bakery');
    mkdirSync(join(dir, 'photos'), { recursive: true });
    writeFileSync(join(dir, 'photos', '빵 1.JPG'), 'photo');
    writeFileSync(join(dir, 'notes.txt'), 'private');
    writeFileSync(join(root, 'outside.png'), 'outside');
    symlinkSync(join(root, 'outside.png'), join(dir, 'link.png'));
    symlinkSync(join(dir, 'notes.txt'), join(dir, 'notes.png'));
    writeFileSync(join(dir, 'big.png'), Buffer.alloc(loadCopilotPolicy().drive.pictureMaxBytes + 1));
    mkdirSync(join(deps.stateRoot, 'copilot', 'copilot-pic'), { recursive: true });
    writeFileSync(join(deps.stateRoot, 'copilot', 'copilot-pic', 'events.jsonl'), `${JSON.stringify({ v: 1, seq: 1, at: new Date().toISOString(), run: 'copilot-pic', type: 'goal', goal: 'x', workdir: dir, mode: 'auto' })}\n`);
    const get = (path: string) => call(`/v1/copilot/runs/copilot-pic/preview?picture=${encodeURIComponent(path)}`);
    const shown = await get('photos/빵 1.JPG');
    expect([shown.status, shown.headers.get('content-type'), await shown.text()]).toEqual([200, 'image/jpeg', 'photo']);
    for (const path of ['../outside.png', join(root, 'outside.png'), 'link.png', 'notes.txt', 'notes.png', 'big.png', 'photos', 'none.png', '']) expect([path, (await get(path)).status]).toEqual([path, 404]);
  });

  test('a run that dies before its first event keeps its error; cancel aborts a live run', async () => {
    const dead = setup(async () => { throw new Error('no brain for role planning'); });
    const r1 = await (await dead.call('/v1/copilot/runs', { method: 'POST', body: JSON.stringify({ goal: 'x', dir: dead.world.dir }) })).json() as { run: string };
    const end = await until(dead.call, r1.run);
    expect([end.events.length, end.error]).toEqual([0, 'no brain for role planning']);

    let aborted = false;
    const slow = setup((_input, signal) => new Promise((resolve) => { signal.addEventListener('abort', () => { aborted = true; resolve(null); }); }));
    const r2 = await (await slow.call('/v1/copilot/runs', { method: 'POST', body: JSON.stringify({ goal: 'x', dir: slow.world.dir }) })).json() as { run: string };
    expect((await slow.call(`/v1/copilot/runs/${r2.run}/cancel`, { method: 'POST' })).status).toBe(200);
    await until(slow.call, r2.run);
    expect(aborted).toBe(true);
    expect((await slow.call('/v1/copilot/runs/not-a-run/events')).status).toBe(400);
  });
});

describe('copilot practice door (KD-PRACTICE-SIMPLE-TRACKS)', () => {
  test('lists the practice goals; a practice start seeds the folder and runs with the track\'s own checks', async () => {
    const root = mkdtempSync(join(tmpdir(), 'copilot-practice-'));
    roots.push(root);
    const dir = join(root, 'plain');
    mkdirSync(dir);
    const seen: Array<{ goal: string; preset: unknown }> = [];
    let n = 0;
    const deps: CopilotRouteDeps = {
      authorize: () => true, stateRoot: join(root, 'state'), modes: () => ['auto', 'elanous'], newRunId: () => `copilot-practice-${++n}`,
      start: async (input) => { seen.push({ goal: input.goal, preset: input.preset }); },
    };
    const call = (path: string, init: RequestInit = {}) => handleCopilot(new Request(`http://d${path}`, { ...init, headers: { 'content-type': 'application/json' } }), deps);
    const list = await (await call('/v1/copilot/practice')).json() as { tracks: Array<{ id: string; minutes: number; seed: string[]; checks: number }> };
    expect(list.tracks.map((t) => [t.id, t.minutes])).toEqual([['mice-rfp', 10], ['design-booth', 10], ['mgmt-notice', 10], ['mgmt-quote', 10], ['mgmt-fnb', 10]]);
    expect((await call('/v1/copilot/runs', { method: 'POST', body: JSON.stringify({ practice: 'nope', dir }) })).status).toBe(400);
    const res = await call('/v1/copilot/runs', { method: 'POST', body: JSON.stringify({ practice: 'mgmt-quote', dir }) });
    expect(res.status).toBe(202);
    expect(readFileSync(join(dir, 'orders.csv'), 'utf8')).toContain('Print Co,A-03,4');
    const admin = loadCopilotPractice().find((t) => t.id === 'mgmt-quote')!;
    expect(seen).toEqual([{ goal: admin.goal, preset: { doneWhen: admin.doneWhen, deliverable: admin.deliverable } }]);
  });
});
