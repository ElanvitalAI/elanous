import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prodInstanceRoot } from '../instance/resolve.js';
import { simCli } from './in-process-cli.js';

for (const command of ['ask', 'chat', 'agent']) {
  test(`${command} answers in a fresh universe with only Codex OAuth`, async () => {
    const home = mkdtempSync(join(tmpdir(), 'eln-fresh-oauth-'));
    // Explicit test universes force fake LLMs (#43475); model a fresh user's home.
    const stateRoot = prodInstanceRoot(home);
    const codexHome = join(home, 'codex');
    const entrypoint = join(home, 'cli.mjs');
    const token = `e30.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.sig`;
    try {
      mkdirSync(codexHome);
      mkdirSync(stateRoot);
      writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({
        auth_mode: 'chatgpt', tokens: { access_token: token, refresh_token: '', account_id: 'sim-account' },
      }));
      writeFileSync(entrypoint, `
        globalThis.fetch = async (input, init) => {
          const request = new Request(input, init);
          if (request.method !== 'POST'
              || new URL(request.url).pathname !== '/backend-api/codex/responses'
              || request.headers.get('authorization') !== ${JSON.stringify(`Bearer ${token}`)}) {
            throw new Error('Unexpected request in isolated OAuth scene: ' + request.url);
          }
          const events = [
            { type: 'response.output_text.delta', delta: 'ok' },
            { type: 'response.completed', response: { id: 'sim-reply', status: 'completed', output: [] } },
          ];
          return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\\n\\n').join(''),
            { headers: { 'content-type': 'text/event-stream' } });
        };
        await import(${JSON.stringify(new URL('../../bin/elanous.mjs', import.meta.url).href)});
      `);
      expect(existsSync(join(stateRoot, 'config.json'))).toBe(false);
      const result = await simCli([command, '--json', 'say ok'], {
        mode: 'spawn', injectTestFlag: false, entrypoint, stateRoot, cwd: home, allowPaths: [[command]],
        env: {
          HOME: home, XDG_CONFIG_HOME: join(home, 'xdg'), CODEX_HOME: codexHome,
          ELANOUS_LLM_MODE: 'real', ELANOUS_REMOTE_CODEX_ACCESS_ONLY: '1',
        },
        timeoutMs: 60_000,
      });
      expect(result.exitCode, result.stderr + result.stdout).toBe(0);
      expect(JSON.parse(result.stdout.trim().split('\n').at(-1)!)).toMatchObject({
        provider: 'openai-codex', reply: 'ok',
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 65_000);
}
