import assert from 'node:assert/strict';
import { LandWorld } from '../../land-graph-world.js';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { simWorldFailure } from '../types.js';

const desktop = join(import.meta.dir, '../../../../apps/desktop');
const config = join(desktop, 'electron-builder.config.cjs');
const load = createRequire(config);

async function runNotaryAfterSignCheck(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
    const app = join(ctx.universeRoot, 'Elanous.app');
    mkdirSync(join(app, 'Contents/Frameworks/Elanous Helper.app'), { recursive: true });
    const calls: string[] = [];
    let signed = false;
    let archive: string | undefined;
    function execFileSync(file: string, args: string[]) {
      calls.push(file === 'xcrun' ? args.slice(0, 2).join(' ') : file);
      if (file === 'codesign') {
        assert.deepEqual([...args], ['--verify', '--deep', '--strict', '--verbose=2', app]);
        if (!signed) throw new Error('Unsigned Helper');
      } else if (file === 'ditto') {
        assert.equal(args[3], app);
        archive = args[4];
      } else if (file === 'xcrun' && args[1] === 'submit') {
        assert.ok(archive);
        assert.equal(args[2], archive);
        throw Object.assign(new Error('submit failed'), { stdout: '{"status":"Invalid","id":"job-17"}' });
      } else if (file === 'xcrun' && args[1] === 'log') {
        assert.deepEqual([...args], ['notarytool', 'log', 'job-17', '--keychain-profile', 'fixture']);
        return '{"issues":[{"path":"Elanous Helper.app","message":"Invalid signature"}]}';
      } else throw new Error('Unexpected command: ' + file);
    }

    const module = { exports: {} as { afterSign(context: unknown): void } };
    runInNewContext(readFileSync(config, 'utf8'), {
      module, __dirname: desktop, process: { env: { ELANOUS_NOTARY_PROFILE: 'fixture' } },
      require(id: string) {
        if (id === 'node:child_process') return { execFileSync };
        if (id === 'node:os') return { tmpdir: () => ctx.universeRoot };
        return load(id);
      },
    });
    const afterSign = () => module.exports.afterSign({
      electronPlatformName: 'darwin', appOutDir: ctx.universeRoot,
      packager: { appInfo: { productFilename: 'Elanous' } },
    });
    try {
      assert.throws(afterSign, /Unsigned Helper/);
      assert.deepEqual(calls, ['codesign']);
      ctx.recorder.event('unsigned-helper', { calls: [...calls] });

      signed = true;
      calls.length = 0;
      assert.throws(afterSign, /notarization not accepted: Invalid/);
      assert.deepEqual(calls, ['codesign', 'ditto', 'notarytool submit', 'notarytool log']);
      const receipt = JSON.parse(readFileSync(join(ctx.universeRoot, 'Elanous.app.notary-job-17.json'), 'utf8'));
      assert.deepEqual(receipt, {
        status: 'Invalid', id: 'job-17',
        notaryLog: { issues: [{ path: 'Elanous Helper.app', message: 'Invalid signature' }] },
      });
      ctx.recorder.event('invalid-submission', { calls, receipt });
    } catch (error) {
      if (error instanceof assert.AssertionError) return simWorldFailure(error.message);
      throw error;
    }
    return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-49144-PROOF',
  title: 'Unsigned Helpers block submission, Invalid logs survive, and landing requires the repaired head receipt',
  async run(ctx) {
    const behaviour = await runNotaryAfterSignCheck(ctx);
    if (!behaviour.ok) return behaviour;

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({
        number: 49144,
        files: [
          'src/ux-sim/sim-world/supervisors/MAC-NOTARY-INVALID-HELPER-SIGN.ts',
        ],
        receiptHead: undefined,
      });
      await world.tick();
      const refusal = world.lastClass(49144);
      if (refusal !== 'no-receipt' || world.merges.size) {
        return { ok: false, reason: 'Missing receipt did not block landing', diff: String(refusal) };
      }
      pr.receiptHead = 'a792f7e96e3706426929236aec3ff20d184a7c91';
      await world.tick();
      const stale = world.lastClass(49144);
      if (stale !== 'stale-head' || world.merges.size) {
        return { ok: false, reason: 'Old receipt did not block landing', diff: String(stale) };
      }
      pr.receiptHead = pr.head;
      await world.tick();
      const merges = world.merges.get(49144);
      ctx.recorder.event('notary.landing', { refusal, stale, merges, violations: world.violations });
      return merges === 1 && !world.violations.length
        ? { ok: true }
        : { ok: false, reason: 'Same-head green receipt did not land once', diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
