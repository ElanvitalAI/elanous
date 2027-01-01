import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Exercise the actual scene in a fresh process: a refused mission must not poison its host's exit status.
test('a successful recovery scene does not leave a failed process exit status', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mission-recovery-exit-'));
  const scene = join(import.meta.dir, 'mission-run-one-per-goal-rest-cross-process-recovery.ts');
  const code = `
    import { simWorldScenarios } from ${JSON.stringify(scene)};
    const result = await simWorldScenarios[0].run({ universeRoot: process.argv[1], recorder: { event() {} } });
    console.log(JSON.stringify(result));
  `;
  try {
    const child = Bun.spawn([process.execPath, '-e', code, root], { stdout: 'pipe', stderr: 'pipe' });
    const [output, error, status] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    expect([status, error, JSON.parse(output)]).toEqual([0, '', { ok: true }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('a recovery scene preserves an existing nonzero host exit status', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mission-recovery-prior-exit-'));
  const scene = join(import.meta.dir, 'mission-run-one-per-goal-rest-cross-process-recovery.ts');
  const code = `
    import { simWorldScenarios } from ${JSON.stringify(scene)};
    process.exitCode = 19;
    const result = await simWorldScenarios[0].run({ universeRoot: process.argv[1], recorder: { event() {} } });
    console.log(JSON.stringify(result));
  `;
  try {
    const child = Bun.spawn([process.execPath, '-e', code, root], { stdout: 'pipe', stderr: 'pipe' });
    const [output, error, status] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    expect([status, error, JSON.parse(output)]).toEqual([19, '', { ok: true }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
