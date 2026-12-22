import { expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const repo = resolve(import.meta.dir, '../..');

test('a loop agent command ends when its work ends, not when its idle brain worker times out', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tick-ends-'));
  try {
    const agy = join(dir, 'agy');
    writeFileSync(agy, `#!/bin/sh\nexec "${process.execPath}" "${join(repo, 'test/fixtures/fake-acp-llm-server.ts')}"\n`);
    chmodSync(agy, 0o755);
    const script = join(dir, 'run.ts');
    writeFileSync(script, `
      import { Command } from ${JSON.stringify(join(repo, 'node_modules/commander'))};
      import { acpLlmPoolFor } from ${JSON.stringify(join(repo, 'src/llm/acp-llm/provider.ts'))};
      import { prewarmAcpBrain } from ${JSON.stringify(join(repo, 'src/llm/acp-llm/route.ts'))};
      import { registerAgentCommands } from ${JSON.stringify(join(repo, 'src/loop-agent/cli.ts'))};
      const warm = await acpLlmPoolFor('agy').warm();
      prewarmAcpBrain('agy:');
      await Bun.sleep(50);
      console.log('warm', warm);
      const loop = new Command();
      registerAgentCommands(loop);
      await loop.parseAsync(['agent', 'no-such-agent', 'status'], { from: 'user' });
      console.log('done');
    `);
    const child = Bun.spawn([process.execPath, script], { cwd: repo, stdout: 'pipe', stderr: 'ignore',
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, ELANOUS_AGY_BIN: agy, HOME: dir } });
    const kill = setTimeout(() => child.kill('SIGKILL'), 25_000);
    const out = await new Response(child.stdout).text();
    await child.exited;
    clearTimeout(kill);
    expect(out).toContain('warm true');
    expect(out).toContain('done');
    expect(child.signalCode).toBeNull();
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 40_000);
