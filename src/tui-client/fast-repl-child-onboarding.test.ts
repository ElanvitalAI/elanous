import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const childEntry = join(import.meta.dir, 'fast-repl-child.ts');
const refusal = 'No config yet — run `elanous` once interactively before using the Next TUI REPL.';

async function startup(config: object): Promise<{ code: number; stderr: string; stdout: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'fast-child-gate-'));
  writeFileSync(join(dir, 'config.json'), JSON.stringify(config));
  const child = Bun.spawn([process.execPath, childEntry, 'test-session', dir], {
    stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
    env: { PATH: process.env.PATH, HOME: dir, XDG_CONFIG_HOME: join(dir, 'xdg'), ELANOUS_HOME: dir },
  });
  try {
    const exited = child.exited;
    const code = await Promise.race([exited, Bun.sleep(3000).then(() => null)]);
    if (code === null) child.kill();
    const finalCode = await exited;
    return { code: code ?? finalCode, stderr: await new Response(child.stderr).text(), stdout: await new Response(child.stdout).text() };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('real child keeps the no-config gate and its actionable diagnostic', async () => {
  const result = await startup({ onboarding: { ready: false, completed: false } });
  expect(result.code).toBe(2);
  expect(result.stderr).toContain(refusal);
}, 10000);

test('configured member provider passes child onboarding gate without ready', async () => {
  const result = await startup({ llm: { provider: 'hq-proxy', baseUrl: 'http://127.0.0.1:1', apiKey: `emt_${'a'.repeat(20)}` }, onboarding: { ready: false, completed: false } });
  expect(result.stderr).not.toContain(refusal);
  expect(result.code).toBe(1);
  // The REPL was reached; this deliberately nonexistent session stops before any provider request.
  expect(result.stdout).toContain('no session matching "test-session"');
}, 10000);

test('a provider without a credential cannot bypass the child gate', async () => {
  const result = await startup({ llm: { provider: 'hq-proxy', baseUrl: 'http://127.0.0.1:1' }, onboarding: { ready: false, completed: false } });
  expect(result.code).toBe(2);
  expect(result.stderr).toContain(refusal);
}, 10000);
