import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { codexMcpStatePath } from '../../../kit/compute-grant/codex-mcp-setup.js';
import { connectCodex, codexStatus, studioMcpPolicy } from '../../../kit/studio-mcp/connect.js';
import { studioFixture } from './atelier-mcp-surface-min.js';

// All faults use private fixture paths. A staging directory deterministically rejects
// atomic writes even when the simulation runs with elevated privileges.
export async function runSharedSeatsFailures(): Promise<void> {
  for (const failure of ['read', 'invalid-ledger', 'config-write', 'ledger-write'] as const) {
    await studioFixture(async ({ cwd, path, desktopDeps, atelierDeps }) => {
      const desktop = { ...desktopDeps, seatsPath: join(cwd, 'desktop-seat') };
      const atelier = { ...atelierDeps, seatsPath: join(cwd, 'atelier-seat') };
      assert.equal((await connectCodex('elanous-desktop', desktop)).ok, true);
      const state = codexMcpStatePath(studioMcpPolicy.server_key, desktop.kitDeps);
      const ledger = state.replace(/\.json$/, '.owners.json');
      if (failure === 'invalid-ledger') await writeFile(ledger, '{broken');
      if (failure === 'read') { await rm(ledger); await mkdir(ledger); }
      const paths = failure === 'read' ? [path, state] : [path, state, ledger];
      const before = await Promise.all(paths.map(p => readFile(p)));
      if (failure === 'config-write' || failure === 'ledger-write') await mkdir(`${failure === 'config-write' ? path : ledger}.${process.pid}.eln-tmp`);
      const result = await connectCodex('atelier', atelier);
      assert.equal(result.ok, false, failure);
      assert.deepEqual(await Promise.all(paths.map(p => readFile(p))), before, failure);
    });
  }

  await studioFixture(async ({ cwd, path, desktopDeps, atelierDeps }) => {
    const original = await readFile(path);
    const desktop = { ...desktopDeps, seatsPath: join(cwd, 'desktop-seat') };
    const atelier = { ...atelierDeps, seatsPath: join(cwd, 'atelier-seat') };
    const gate = join(cwd, 'gate');
    const modulePath = new URL('../../../kit/studio-mcp/connect.ts', import.meta.url).href;
    const script = `
      import { existsSync, writeFileSync } from 'node:fs';
      import { connectCodex, disconnectCodex } from ${JSON.stringify(modulePath)};
      const [mode, owner, data, ready, gate] = process.argv.slice(1);
      if (mode === 'connect') { writeFileSync(ready, 'ready'); while (!existsSync(gate)) await Bun.sleep(2); }
      const result = mode === 'connect' ? await connectCodex(owner, JSON.parse(data)) : await disconnectCodex(owner, JSON.parse(data));
      console.log(JSON.stringify(result));
    `;
    const launch = (mode: string, owner: string, deps: unknown) => Bun.spawn(
      [process.execPath, '-e', script, mode, owner, JSON.stringify(deps), join(cwd, `${owner}.ready`), gate],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    const collect = async (p: ReturnType<typeof launch>) => {
      const [out, err, exit] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      assert.equal(exit, 0, err);
      return JSON.parse(out.trim());
    };
    const p1 = launch('connect', 'elanous-desktop', desktop);
    const p2 = launch('connect', 'atelier', atelier);
    try {
      const deadline = Date.now() + 10000;
      while ((!existsSync(join(cwd, 'elanous-desktop.ready')) || !existsSync(join(cwd, 'atelier.ready'))) && Date.now() < deadline) await Bun.sleep(5);
      assert.ok(existsSync(join(cwd, 'elanous-desktop.ready')) && existsSync(join(cwd, 'atelier.ready')), 'workers did not reach barrier');
      await writeFile(gate, 'go');
      const results = await Promise.all([collect(p1), collect(p2)]);
      assert.deepEqual(results.map(r => r.ok), [true, true]);
      const args = (Bun.TOML.parse(await readFile(path, 'utf8')) as any).mcp_servers[studioMcpPolicy.server_key].args as string[];
      assert.equal(args.filter(x => x === desktop.seatsPath).length, 1);
      assert.equal(args.filter(x => x === atelier.seatsPath).length, 1);
      const status = await codexStatus(desktop);
      assert.deepEqual(status.status === 'connected' && [...status.owners].sort(), ['atelier', 'elanous-desktop']);
      // A fresh process repeats startup injection without duplicating either seat.
      assert.equal((await collect(launch('connect', 'atelier', atelier))).ok, true);
      const restarted = (Bun.TOML.parse(await readFile(path, 'utf8')) as any).mcp_servers[studioMcpPolicy.server_key].args as string[];
      assert.equal(restarted.filter(x => x === desktop.seatsPath).length, 1);
      assert.equal(restarted.filter(x => x === atelier.seatsPath).length, 1);
      // Fresh processes read durable state and remove only their own injection.
      assert.deepEqual((await collect(launch('disconnect', 'elanous-desktop', desktop))).owners, ['atelier']);
      const remaining = (Bun.TOML.parse(await readFile(path, 'utf8')) as any).mcp_servers[studioMcpPolicy.server_key].args as string[];
      assert.ok(remaining.includes(atelier.seatsPath));
      assert.ok(!remaining.includes(desktop.seatsPath));
      assert.equal((await collect(launch('disconnect', 'atelier', atelier))).restored, true);
      assert.deepEqual(await readFile(path), original);
    } finally {
      p1.kill(); p2.kill();
      await rm(gate, { force: true });
    }
  });
}
