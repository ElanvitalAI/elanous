import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MsgStore } from '../msg/msg-store.js';
import { ptyAvailable, startPty, unregisterPty } from '../pty-shell/registry.js';

test.skipIf(!ptyAvailable())('dashboard redelivers failed seat mail before acknowledging it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'seat-mail-pty-'));
  const home = join(root, 'home');
  // --test and --config-dir explicitly select root as the dashboard state universe.
  const state = root;
  const cwd = join(root, 'seats', 'TESTSEAT');
  mkdirSync(join(state, 'msg'), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  mkdirSync(join(home, 'elanous-hq', 'seat-state', 'TESTSEAT'), { recursive: true });
  const db = join(state, 'msg', 'messages.db');
  const store = new MsgStore(db);
  const message = store.post({ from: 'OP', to: 'TESTSEAT', body: 'isolated regression mail marker' });
  let requests = 0;
  let retryObservedCursor: number | undefined;
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
    if (new URL(req.url).pathname === '/v1/models') return Response.json({ data: [{ id: 'seat-mail-test' }] });
    if (new URL(req.url).pathname !== '/v1/chat/completions') return new Response('not found', { status: 404 });
    requests++;
    const body = await req.text();
    if (body.includes('isolated regression mail marker')) {
      if (retryObservedCursor === undefined) {
        retryObservedCursor = store.getCursor('TESTSEAT');
        return new Response('injected model failure', { status: 400 });
      }
      expect(store.getCursor('TESTSEAT')).toBe(0);
    }
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'test response' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  } });
  writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, llm: { provider: 'local', model: 'seat-mail-test', baseUrl: `http://127.0.0.1:${server.port}/v1` }, skillRouter: { llmFallback: false }, mcp: { enabled: false } }));
  const env: Record<string, string> = { ...process.env as Record<string, string>, NODE_ENV: 'development', HOME: home, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_DATA_DIR: join(root, 'data'), ELANOUS_SKIP_LOGIN_ENV: '1', TERM: 'xterm-256color', COLUMNS: '120', LINES: '30' };
  for (const key of Object.keys(env)) if (/(_API_KEY|_TOKEN|_AUTH|_SECRET)$|^(ANTHROPIC|OPENAI|OPENROUTER|XAI|GROK|GEMINI|GOOGLE|CODEX|CLAUDE|AWS|BEDROCK|ELANOUS_CODEX)/i.test(key)) delete env[key];
  for (const key of ['ELANOUS_TEST_FAKE_LLM', 'XDG_CONFIG_HOME', 'ELANOUS_CONFIG_DIR']) delete env[key];
  const cli = resolve(import.meta.dir, '../../bin/elanous.mjs');
  const pty = startPty({ cmd: 'bun', args: [cli, `--test=${root}`, '--config-dir', root, '--legacy'], workdir: cwd, cols: 120, rows: 30, env, unsetEnv: ['ELANOUS_TEST_FAKE_LLM', 'XDG_CONFIG_HOME', 'ELANOUS_CONFIG_DIR'] });
  try {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline && !(await pty.renderScreen()).split('\n').some(line => line.trim() === '❯')) await Bun.sleep(100);
    if (Date.now() >= deadline) throw new Error(`dashboard prompt timeout; requests=${requests}; screen=${(await pty.renderScreen()).slice(-2500)}`);
    pty.write('start isolated turn\r');
    while (Date.now() < deadline && store.getCursor('TESTSEAT') !== message.id) await Bun.sleep(100);
    if (retryObservedCursor === undefined) throw new Error(`mail request not observed; requests=${requests}; cursor=${store.getCursor('TESTSEAT')}; screen=${(await pty.renderScreen()).slice(-2500)}`);
    expect(retryObservedCursor).toBe(0);
    expect(store.getCursor('TESTSEAT')).toBe(message.id);
    expect(requests).toBeGreaterThanOrEqual(3);
  } finally {
    pty.kill(); unregisterPty(pty.id); server.stop(true); store.close(); rmSync(root, { recursive: true, force: true });
  }
}, { timeout: 100_000 });
