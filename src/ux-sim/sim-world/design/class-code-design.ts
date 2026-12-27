// CLASS-CODE-ROLE-BRAIN — a PC whose only AI is a class code: one Korean line draws a board of three screens in Korean, «제목 색을
// 파랑으로» changes only the title's text colour even when the model answers a colour name, undo takes it back, and a refused relay is
// «no AI» (never a question). The brain route, the relay provider, the daemon route and the store are the product's; the relay is a stand-in.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setElanousConfigDir } from '../../../elanous-config-dir.js';
import { layerPaint } from '../../../design/layer-style-edit.js';
import type { DesignBoard } from '../../../design/design-model.js';
import { brainStatePath } from '../../../kit/compute-grant/brain-setup.js';
import { seatsFile } from '../../../kit/compute-grant/client.js';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'CLASS-CODE-DESIGN';
const relay = 'https://class-relay.example.test';
const model = 'class/small-model';
const plan = { steps: [['첫 화면', '동네 빵집'], ['메뉴', '식빵'], ['오시는 길', '역에서 5분']].map(([title, text]) => ({ title, elements: [{ kind: 'text', text }, { kind: 'button', text: '더 보기' }] })) };
const RESULT = 'CLASS-CODE-DESIGN-RESULT ';

/** The body: runs in a process of its own, whose home and environment hold nothing but the class code. Returns what went wrong, or null. */
async function onClassCodeOnlyPc(universe: string, seed: number): Promise<string | null> {
  const root = join(universe, 'state'), project = join(universe, 'site');
  for (const dir of [root, project]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  setElanousConfigDir(root);
  const asked: Array<{ system: string; model: string; token: string | null }> = [];
  let status = 200;
  const seats = seatsFile(effectiveInstanceRoot());
  mkdirSync(join(seats, '..'), { recursive: true, mode: 0o700 });
  writeFileSync(seats, JSON.stringify({ seats: [{ relay, grant: 'class', seat: `seat-${seed}`, token: 'egs_scene', from: 'Class', jobs: ['llm-key'], until: '2099-01-01T00:00:00.000Z', redeemedAt: '2026-12-24T00:00:00.000Z' }] }), { mode: 0o600 });
  writeFileSync(brainStatePath(seats), JSON.stringify({ entries: [], relay: { grant: 'class', seat: `seat-${seed}`, apiBase: `${relay}/llm/openai/v1`, model } }), { mode: 0o600 });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input as never, init);
    if (!req.url.startsWith(relay)) throw new Error(`the scene reached outside: ${new URL(req.url).host}`);
    const body = await req.json() as { model: string; messages: Array<{ role: string; content: unknown }> };
    const system = JSON.stringify(body.messages);
    asked.push({ system, model: body.model, token: req.headers.get('authorization') });
    if (status !== 200) return Response.json({ error: { message: 'Not available through the class relay.', code: 'path-not-allowed' } }, { status });
    const answer = system.includes('edits') ? '```json\n{"edits":[{"layerId":"layer-1-1","property":"color","value":"blue"}]}\n```' : JSON.stringify(plan);
    return new Response(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta: { role: 'assistant', content: answer }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  let n = 0;
  const call = async (path: string, body: unknown) => {
    const res = await handleDesignBoards(new Request(`http://pc${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), path,
      { resolveRepository: () => ({ repoRoot: project, repoSource: 'config' }), newId: () => `board-${++n}` });
    return { status: res.status, body: await res.json() as { ok: boolean; reason?: string; why?: string; board?: DesignBoard; edits?: Array<{ layerId: string; property: string; after: string }> } };
  };

  const made = await call('/v1/design/boards', { action: 'from-prompt', prompt: `동네 빵집 소개 페이지 ${seed}`, device: 'web' });
  const board = made.body.board;
  if (made.status !== 201 || !board) return `no board was drawn: ${made.status} ${JSON.stringify(made.body).slice(0, 200)}`;
  if (board.frames.map(f => f.title).join() !== '첫 화면,메뉴,오시는 길') return `other screens: ${board.frames.map(f => f.title).join()}`;
  if (!asked[0]!.system.includes('language of the request')) return 'the model was not asked for the language of the request';
  if (asked.some(a => a.model !== model || a.token !== 'Bearer egs_scene')) return 'a call did not use the AI of the code';

  const proposed = await call(`/v1/design/boards/${board.id}`, { action: 'propose-edit', frameId: 'frame-1', say: '제목 색을 파랑으로' });
  const edit = proposed.body.edits?.[0];
  if (proposed.status !== 200 || proposed.body.edits?.length !== 1 || edit?.property !== 'color' || edit.after !== '#2563EB') return `the colour was not understood: ${JSON.stringify(proposed.body).slice(0, 200)}`;
  const next = { ...board, frames: board.frames.map(f => f.id !== 'frame-1' ? f : { ...f, layers: f.layers.map(l => l.id !== edit.layerId ? l : { ...l, style: { ...l.style, color: edit.after } }) }) };
  const put = await handleDesignBoards(new Request(`http://pc/v1/design/boards/${board.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(next) }), `/v1/design/boards/${board.id}`, { resolveRepository: () => ({ repoRoot: project, repoSource: 'config' }) });
  const saved = ((await put.json()) as { board?: DesignBoard }).board;
  const paint = saved && saved.frames.map(f => f.layers.map(l => [layerPaint(saved, l).color, layerPaint(saved, l).fill]));
  if (put.status !== 200 || JSON.stringify(paint) !== JSON.stringify([[['#2563EB', null], ['#ffffff', '#2f6feb']], [['#111111', null], ['#ffffff', '#2f6feb']], [['#111111', null], ['#ffffff', '#2f6feb']]])) return `more or less than the title changed: ${put.status} ${JSON.stringify(paint)}`;
  const undone = await call(`/v1/design/boards/${board.id}`, { action: 'undo' });
  if (!undone.body.board || JSON.stringify(undone.body.board.frames) !== JSON.stringify(board.frames)) return `undo did not bring the board back: ${JSON.stringify(undone.body).slice(0, 200)}`;

  status = 404;
  const refused = await call('/v1/design/boards', { action: 'from-prompt', prompt: '예약 앱', device: 'web' });
  if (refused.status !== 503 || refused.body.reason !== 'no-llm') return `a refused relay did not read as «no AI»: ${refused.status} ${JSON.stringify(refused.body).slice(0, 200)}`;
  const words = await call(`/v1/design/boards/${board.id}`, { action: 'propose-edit', frameId: 'frame-1', say: '제목 색을 파랑으로' });
  if (words.status !== 422 || words.body.why !== 'Could not get a proposal') return `a refused relay leaked its words: ${JSON.stringify(words.body).slice(0, 200)}`;
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A class code alone draws a board from one line and changes it by words',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'home');
    mkdirSync(home, { recursive: true, mode: 0o700 });
    // The logins of the machine that runs this scene must be out of reach, and the home folder is read once when a process starts.
    const child = Bun.spawn([process.execPath, import.meta.path, ctx.universeRoot, String(ctx.seed)], {
      cwd: ctx.universeRoot, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 60_000,
      env: { PATH: process.env.PATH ?? '', HOME: home, TMPDIR: process.env.TMPDIR ?? '/tmp', ELANOUS_LLM_MODE: 'real' },
    });
    const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    await child.exited;
    const line = out.split('\n').find(l => l.startsWith(RESULT));
    if (!line) return simWorldFailure(`the scene's process gave no result: ${err.slice(-600)}`, id);
    const why = JSON.parse(line.slice(RESULT.length)) as string | null;
    ctx.recorder.event('design.class-code', { ok: why === null });
    return why === null ? { ok: true } : simWorldFailure(why, id);
  },
}];

if (import.meta.main) {
  const why = await onClassCodeOnlyPc(process.argv[2]!, Number(process.argv[3]));
  console.log(`${RESULT}${JSON.stringify(why)}`);
  process.exit(0);
}
