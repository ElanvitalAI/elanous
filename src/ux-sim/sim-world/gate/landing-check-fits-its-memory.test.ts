import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const scene = join(import.meta.dir, 'landing-check-fits-its-memory.ts');

test('same-seed scenes in separate processes keep their fixtures isolated and clean up', async () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-scene-isolation-'));
  const script = `import { simWorldScenarios } from ${JSON.stringify(scene)};
    const result = await simWorldScenarios[0].run({ universeRoot: ${JSON.stringify(root)}, seed: 17, recorder: { event() {} } });
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 1;`;
  const run = async () => {
    const child = Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { stdout: stdout.trim(), stderr, exitCode };
  };
  try {
    const results = await Promise.all([run(), run()]);
    results.push(await run());
    for (const result of results) {
      expect(result.exitCode, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ ok: true });
    }
    expect(readdirSync(root)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

test('scene cleans its private fixture when the recorder fails', async () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-scene-failure-'));
  const script = `import { simWorldScenarios } from ${JSON.stringify(scene)};
    try {
      await simWorldScenarios[0].run({ universeRoot: ${JSON.stringify(root)}, seed: 17, recorder: { event() { throw new Error('recorder failed'); } } });
      process.exitCode = 1;
    } catch (error) {
      console.log(error.message);
    }`;
  try {
    const child = Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect(exitCode, stderr).toBe(0);
    expect(stdout.trim()).toBe('recorder failed');
    expect(readdirSync(root)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
