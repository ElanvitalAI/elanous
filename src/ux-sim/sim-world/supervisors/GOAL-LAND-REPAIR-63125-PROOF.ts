import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63125-PROOF',
  title: 'Guest announcement and guest counting share the real CLI',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-cli');
    const run = async (...args: string[]) => {
      const proc = Bun.spawn([process.execPath, 'src/index.ts', '--config-dir', root, ...args], {
        stdout: 'pipe', stderr: 'pipe', env: { ...process.env, HOME: ctx.universeRoot },
      });
      const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      assert.equal(code, 0, `CLI failed: ${stderr}`);
      return stdout;
    };
    const help = await run('guests', '--help');
    assert.match(help, /\bsay\b/);
    assert.match(help, /\bin\b/);
    assert.match(help, /\bout\b/);
    assert.match(await run('guests', 'say', 'Gather at seven', '--for', '2s'), /Sentence published/);
    const announcement = JSON.parse(readFileSync(join(root, 'device-door', 'announcement.json'), 'utf8'));
    assert.equal(announcement.text, 'Gather at seven');
    assert.equal(typeof announcement.until, 'number');
    assert.match(await run('guests', 'in', '--help'), /Count one guest in/);
    assert.match(await run('guests', 'out', '--help'), /Count one guest out/);
    return { ok: true };
  },
}];
