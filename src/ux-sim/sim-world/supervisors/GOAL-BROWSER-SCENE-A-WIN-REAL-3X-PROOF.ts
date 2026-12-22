import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerBrowserAnnotateCommand } from '../../../cli/browser-annotate-cli.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-SCENE-A-WIN-REAL-3X-PROOF',
  title: 'Windows Scene A receipts must span a restart on the connected installation',
  async run({ universeRoot }) {
    const home = mkdtempSync(join(universeRoot, 'win-scene-a-'));
    const ledger = join(home, 'attempts.jsonl'), metrics = join(home, 'metrics.json');
    const recording = join(home, 'masked-recording');
    const state = { packaged: true, platform: 'win32', version: '1.0.0',
      device: 'a'.repeat(64), launch: crypto.randomUUID() };
    async function cli(...args: string[]) {
      const program = new Command().exitOverride();
      let output = '', status = 0;
      registerBrowserAnnotateCommand(program, { out: { log: s => { output = s; } }, exit: n => { status = n; } });
      await program.parseAsync(['browser', 'device-lane', ...args], { from: 'user' });
      const result = JSON.parse(output);
      assert.equal(status, result.ok ? 0 : 1);
      return result;
    }
    const check = () => cli('check', ledger, '--scene', 'A', '--platform', 'win32');
    async function record(canaries = 0, backup = false) {
      writeFileSync(metrics, JSON.stringify({ completed: true, seconds: 60, taps: 1, handleVerified: true, canaries }));
      const result = await cli('record', ledger, '--scene', 'A', '--metrics', metrics,
        '--signature-verified', ...(backup ? ['--recording', recording] : []));
      assert.equal(result.ok, canaries === 0);
    }
    try {
      writeFileSync(recording, 'synthetic masked recording');
      setDesktopBrowserDeps({
        readDir: () => ['browser-bridge.json'],
        readText: () => JSON.stringify({ port: 4321, token: 'synthetic-bridge' }),
        fetchImpl: async (url, init) => {
          assert.equal(new URL(String(url)).pathname.split('/').at(-1), 'state');
          assert.equal(JSON.parse(String(init.body)).rehearsal, true);
          return Response.json({ ok: true, ...state });
        },
      });
      await record();
      await record();
      await record(0, true);
      assert.equal((await check()).reason, 'Restart the desktop and rerun');
      state.launch = crypto.randomUUID();
      await record(1);
      await record();
      await record();
      assert.equal((await check()).reason, 'Repeat the scene');
      state.launch = crypto.randomUUID();
      await record(0, true);
      assert.deepEqual(await check(), { ok: true, required: 3, scene: 'A', platform: 'win32', consecutive: 3, reason: null });
      assert.equal((await cli('gate', ledger)).ok, false);
      for (const change of [{ device: 'b'.repeat(64) }, { version: '1.0.1' }, { packaged: false }, { platform: 'darwin' }]) {
        const original = { ...state };
        Object.assign(state, change);
        assert.equal((await check()).ok, false);
        Object.assign(state, original);
      }
      await record();
      state.launch = crypto.randomUUID();
      await record();
      await record();
      assert.equal((await check()).reason, 'Back up a recording');
      return { ok: true };
    } finally {
      setDesktopBrowserDeps(null);
      rmSync(home, { recursive: true, force: true });
    }
  },
}];
