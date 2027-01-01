import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('fleet body search after edit or failed command, chat guards and limits', () => {
  const root = mkdtempSync(join(tmpdir(), 'body-search-'));
  try {
    const script = `const {simWorldScenarios}=await import(process.argv[1]); console.log('RESULT '+JSON.stringify(await simWorldScenarios[0].run({})));`;
    const run = Bun.spawnSync([process.execPath, '-e', script, join(import.meta.dir, 'BODY-EDIT-THEN-SEARCH-GOES-ON.ts')], {
      env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_LLM_MODE: 'fake' }, stdout: 'pipe', stderr: 'pipe',
    });
    expect(run.exitCode).toBe(0);
    const result = run.stdout.toString().split('\n').find(line => line.startsWith('RESULT '));
    expect(result ?? run.stderr.toString()).toBe('RESULT {"ok":true}');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('fleet body search is repeatable in two concurrent fresh processes', async () => {
  const roots = [mkdtempSync(join(tmpdir(), 'body-search-a-')), mkdtempSync(join(tmpdir(), 'body-search-b-'))];
  try {
    const script = `const {simWorldScenarios}=await import(process.argv[1]); console.log('RESULT '+JSON.stringify(await simWorldScenarios[0].run({})));`;
    const runs = roots.map(root => Bun.spawn([process.execPath, '-e', script, join(import.meta.dir, 'BODY-EDIT-THEN-SEARCH-GOES-ON.ts')], {
      env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_LLM_MODE: 'fake' }, stdout: 'pipe', stderr: 'pipe',
    }));
    const results = await Promise.all(runs.map(async run => ({
      exitCode: await run.exited,
      stdout: await new Response(run.stdout).text(),
      stderr: await new Response(run.stderr).text(),
    })));
    for (const result of results) {
      expect(result.exitCode).toBe(0);
      expect(result.stdout.split('\n').find(line => line.startsWith('RESULT ')) ?? result.stderr).toBe('RESULT {"ok":true}');
    }
  } finally { for (const root of roots) rmSync(root, { recursive: true, force: true }); }
}, 60_000);
