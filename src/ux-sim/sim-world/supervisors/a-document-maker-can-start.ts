// A-DOCUMENT-MAKER-CAN-START — S: since #59340 the document maker runs inside a write boundary that opens only the work folder. C: `eln agent` could not
// write its own chat file there, ended before it asked an AI, and the caller read «failed without a diagnostic». The scenes stayed green because their
// maker was a small shell script. A: the parent hands over one folder of this run; nothing else opens, and no sign-in is renewed where it cannot be kept.
// Real: the maker step as the graph starts it, `eln agent` itself, the boundary of this computer, the sign-in store. Made up: the AI, the sign-in, its server.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse as parseYaml } from 'yaml';
import type { SimWorldScenario } from '../types.js';

type Seen = Record<string, unknown>;
const STEP = resolve('scripts/graph-units/verbs/headless-goal-loop.ts');

/** An AI that writes hello.txt with its first answer and says done with the next. */
async function madeUpAi(): Promise<{ url: string; asked: () => number; end: () => void }> {
  let asked = 0;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (part) => { body += String(part); }).on('end', () => {
      if (req.url?.endsWith('/models')) { res.end(JSON.stringify({ data: [{ id: 'made-up-ai', object: 'model' }] })); return; }
      asked++;
      const ask = JSON.parse(body || '{}') as { stream?: boolean; tools?: { function?: { name?: string } }[]; messages?: unknown[] };
      const write = ask.tools?.some((t) => t.function?.name === 'Write') && !JSON.stringify(ask.messages).includes('call_made1');
      const say = write ? { tool_calls: [{ index: 0, id: 'call_made1', type: 'function', function: { name: 'Write', arguments: JSON.stringify({ file_path: 'hello.txt', content: 'hello\n' }) } }] }
        : { content: 'hello.txt holds one greeting line. DONE' };
      const end = write ? 'tool_calls' : 'stop';
      if (!ask.stream) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: null, ...say }, finish_reason: end }] })); return; }
      const part = (choice: object): string => `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'made-up-ai', choices: [{ index: 0, ...choice }] })}\n\n`;
      res.setHeader('content-type', 'text/event-stream');
      res.end(`${part({ delta: { role: 'assistant', ...say }, finish_reason: null })}${part({ delta: {}, finish_reason: end })}data: [DONE]\n\n`);
    });
  });
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/v1`, asked: () => asked, end: () => { server.close(); server.closeAllConnections(); } };
}

/** What a sign-in that ends soon does here: `asked` = how often the made-up sign-in server gave a new one. */
const SIGN_IN = `
  const { loadFreshCodexAuthState } = await import(${JSON.stringify(pathToFileURL(resolve('src/oauth/codex.ts')).href)});
  let asked = 0;
  const fetchImpl = async () => { asked++; return new Response(JSON.stringify({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 }), { status: 200, headers: { 'content-type': 'application/json' } }); };
  let used; try { used = (await loadFreshCodexAuthState({ fetchImpl, mirrorCodex: false }))?.tokens.accessToken ?? null; } catch (e) { used = String(e.message).slice(0, 53); }
  (await import('node:fs')).writeFileSync(process.argv.at(-1), JSON.stringify({ asked, used }));`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-DOCUMENT-MAKER-CAN-START', title: 'A document maker starts inside its write boundary, writes the document and nothing else',
  async run(ctx) {
    const home = join(realpathSync(ctx.universeRoot), 'home'), state = join(home, '.elanous'), temp = join(home, 'temp'), bin = join(home, 'bin'), empty = join(home, 'empty');
    for (const dir of [join(state, 'sessions'), temp, bin, empty]) mkdirSync(dir, { recursive: true });
    const graph = parseYaml(ctx.readProduct('graphs/units/verbs/make-doc.yaml')) as { graph: { id: string }; nodes: { id: string; recipe: string }[] };
    const step = graph.nodes.find((node) => node.recipe === 'cmd:headless-goal-loop')!.id;
    const ai = await madeUpAi(), seen: Record<string, Seen> = {};
    const config = (model: string): void => writeFileSync(join(state, 'config.json'), JSON.stringify({ llm: { provider: 'local', model, baseUrl: ai.url } }));
    const configAcpWithoutModel = (): void => writeFileSync(join(state, 'config.json'), JSON.stringify({ llm: { provider: 'acp:claude' } }));
    // The folder an installed `eln` lives in is left out: the program under test is this one.
    const usual = (process.env.PATH ?? '').split(':').filter((dir) => dir && !existsSync(join(dir, 'eln')));
    const env = (path: string): NodeJS.ProcessEnv => ({ PATH: [path, ...usual].join(':'), HOME: home, TMPDIR: temp, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', NODE_ENV: 'production', ELANOUS_GRAPH_DRY_RUN: '0' });
    const run = (argv: readonly string[], cwd: string, more: NodeJS.ProcessEnv): Promise<string> => new Promise((done) => {
      const child = spawn(argv[0]!, argv.slice(1), { cwd, env: more, stdio: ['ignore', 'pipe', 'pipe'], timeout: 150_000 });
      let out = ''; child.stdout.on('data', (b) => { out += String(b); }); child.stderr.on('data', (b) => { ctx.recorder.event('maker-stderr', { text: String(b).slice(0, 400) }); });
      child.on('close', () => done(out));
    });
    /** The maker step on a folder of its own. `path` = where `eln` is looked for first. */
    const make = async (name: string, path: string): Promise<Seen & { work: string }> => {
      const work = join(home, name), context = join(home, `${name}.json`); mkdirSync(work);
      writeFileSync(context, JSON.stringify({ graphId: graph.graph.id, runId: name, nodeId: step,
        input: { ask: 'Create hello.txt with one greeting line.', context: { workdir: work, artifacts: join(home, `${name}-artifacts`) } }, outputs: {} }));
      const out = await run([process.execPath, STEP], resolve('.'), { ...env(path), ELANOUS_GRAPH_CONTEXT: context });
      try { return { ...JSON.parse(out.trim().split('\n').at(-1) ?? '{}') as Seen, work }; } catch { return { reason: `no answer: ${out.slice(-400)}`, work }; }
    };
    /** `eln` as a small program: `lines` run where the maker runs. */
    const pretend = (lines: string): void => { writeFileSync(join(bin, 'eln'), `#!/bin/sh\n${lines}\nprintf '# done' > note.md\nprintf '{"reply":"ok"}\\n'\n`); chmodSync(join(bin, 'eln'), 0o755); };
    const text = (path: string): string | null => existsSync(path) ? readFileSync(path, 'utf8') : null;
    const json = (path: string): unknown => JSON.parse(text(path) ?? 'null');
    const wallOf = (made: Seen): string => String((made.evidence as Seen | undefined)?.['write-wall'] ?? '');
    const runFolders = (): number => readdirSync(temp).filter((f) => f.startsWith('elanous-maker-')).length;
    const triesLeft = (): number => readdirSync(state).filter((f) => f.endsWith('.tmp') || f.endsWith('.try')).length;
    try {
      // 1. The real program, a clean home, a made-up AI.
      config('made-up-ai');
      const real = await make('real', empty), noted = wallOf(real), walled = !noted;
      seen.real = { outcome: real.outcome, reason: real.outcome === 'done' ? null : String(real.reason).slice(-400), wrote: text(join(real.work, 'hello.txt')), askedTheAi: ai.asked() > 0,
        said: walled || (noted.startsWith('ran without the write wall') && String(real.result).includes(noted)),
        chatsLeft: walled ? readdirSync(join(state, 'sessions')).filter((f) => f.endsWith('.jsonl')).length : 0, runFolders: runFolders() };
      // 2. What it tries to write: its own places take it, everything else stays as it was.
      const kept = { config: join(state, 'config.json'), chat: join(state, 'sessions', 'other.jsonl'), signIn: join(state, 'auth.json'), hook: join(state, 'hooks', 'start.sh'), outside: join(home, 'outside.md') };
      mkdirSync(join(state, 'hooks'));
      for (const path of [kept.chat, kept.hook, kept.outside]) writeFileSync(path, 'as before');
      const signIn = (expiresAt: number): void => writeFileSync(kept.signIn, JSON.stringify({ version: 1, providers: { 'openai-codex': {
        tokens: { accessToken: 'old-access', refreshToken: 'old-refresh', expiresAt, tokenType: 'Bearer' }, lastRefresh: '2026-01-01T00:00:00.000Z', authMode: 'chatgpt' } } }));
      signIn(Date.now() + 90_000);
      const before = Object.fromEntries(Object.entries(kept).map(([k, path]) => [k, text(path)]));
      const probe = join(home, 'sign-in.ts'); writeFileSync(probe, SIGN_IN);
      const quiet = '2>/dev/null || true', look = `'${process.execPath}' '${probe}' "$PWD/sign-in.json" ${quiet}`;
      if (walled) {
        pretend([...Object.values(kept).map((path) => `(printf changed > '${path}') ${quiet}`), `(printf new > '${join(state, 'worker-list.json')}') ${quiet}`,
          `(printf own > "$ELANOUS_SESSION_ROOT/mine.jsonl" && printf own > "$TMPDIR/mine" && printf yes > own.txt) ${quiet}`, look].join('\n'));
        const tried = await make('tried', bin);
        seen.tried = { outcome: tried.outcome, changed: Object.entries(kept).filter(([k, path]) => text(path) !== before[k]).map(([k]) => k), added: existsSync(join(state, 'worker-list.json')),
          ownPlaces: text(join(tried.work, 'own.txt')), signIn: json(join(tried.work, 'sign-in.json')), runFolders: runFolders(), triesLeft: triesLeft() };
        // The same sign-in, already over: it says so and still is not renewed.
        signIn(Date.now() - 60_000); pretend(look);
        const over = await make('over', bin);
        seen.over = { signIn: json(join(over.work, 'sign-in.json')), kept: text(kept.signIn)?.includes('old-refresh') };
      }
      // 3. Outside the boundary the renewal is the usual one, and the new sign-in is kept.
      signIn(Date.now() + 90_000);
      const answer = join(home, 'outside.json'); await run([process.execPath, probe, answer], home, env(empty));
      seen.outside = { signIn: json(answer), kept: text(kept.signIn)?.includes('new-refresh'), triesLeft: triesLeft() };
      // 4. An AI that is a separate program keeps its sign-in in its own home: no boundary, and it is said.
      config('claude:claude-made-up'); pretend('printf %s "$ELANOUS_SESSION_ROOT" > root.txt');
      const program = await make('program', bin), why = wallOf(program);
      seen.program = { outcome: program.outcome, handedOver: text(join(program.work, 'root.txt')), said: why.startsWith('ran without the write wall') && String(program.result).includes(why) };
      // 5. The provider alone is enough; no model reference is configured.
      configAcpWithoutModel(); pretend('printf %s "$ELANOUS_SESSION_ROOT" > root.txt');
      const programWithoutModel = await make('program-without-model', bin), noModelWhy = wallOf(programWithoutModel);
      seen.programWithoutModel = { outcome: programWithoutModel.outcome, handedOver: text(join(programWithoutModel.work, 'root.txt')), said: noModelWhy.startsWith('ran without the write wall') && String(programWithoutModel.result).includes(noModelWhy) };
      // 6. A maker that fails says why.
      config('made-up-ai'); pretend('echo "the made-up reason" >&2; exit 3');
      const failed = await make('failed', bin);
      seen.failed = { outcome: failed.outcome, reason: String(failed.reason).includes('the made-up reason') };
      const want: Record<string, Seen> = {
        real: { outcome: 'done', reason: null, wrote: 'hello\n', askedTheAi: true, said: true, chatsLeft: 0, runFolders: 0 },
        ...(walled ? { tried: { outcome: 'done', changed: [], added: false, ownPlaces: 'yes', signIn: { asked: 0, used: 'old-access' }, runFolders: 0, triesLeft: 0 },
          over: { signIn: { asked: 0, used: 'OpenAI Codex sign-in expired: the sign-in ran out, an' }, kept: true } } : {}),
        outside: { signIn: { asked: 1, used: 'new-access' }, kept: true, triesLeft: 0 },
        program: { outcome: 'done', handedOver: '', said: true },
        programWithoutModel: { outcome: 'done', handedOver: '', said: true },
        failed: { outcome: 'failed', reason: true },
      };
      const wrong = Object.keys(want).filter((k) => JSON.stringify(seen[k]) !== JSON.stringify(want[k]));
      ctx.recorder.event('maker-in-its-wall', { walled, ...seen });
      return wrong.length ? { ok: false, diff: wrong.map((k) => `${k}: want ${JSON.stringify(want[k])} · seen ${JSON.stringify(seen[k])}`).join(' ‖ ') } : { ok: true };
    } finally { ai.end(); }
  },
}];
