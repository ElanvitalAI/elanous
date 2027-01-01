import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRecipeStore, runWithRecipe, type RecipeDriver } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { parseScreenRecordings, recordedBrainHost } from '../../../graph-v2/play/screen-recording.js';
import { CoevoProductError, runCoevoAzureRehearsal, type CoevoAttemptInput } from '../../../rtcu/coevo-demo-rehearsal.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'COEVO-DEMO-REHEARSAL-AZURE-3X';

function buildAttempt(root: string, run: string, seed: number, opts?: { secretFrame?: boolean; failProduct?: 'weave' }): Promise<CoevoAttemptInput> {
  const [settings] = parseScreenRecordings(readFileSync(join(import.meta.dir,
    '../../../graph-v2/play/fixtures/weave-screen-action.screen.json'), 'utf8'));
  const recording = { ...settings!, id: run, lines: [settings!.lines[0]!.split(' #')[0]!] };
  const app = recording.targetApp;
  const say = 'Open display settings';
  const { host } = recordedBrainHost(recording);
  const storeDir = join(root, 'recipes');
  const store = createRecipeStore(storeDir, `azure3x-${seed}-${'k'.repeat(28)}`);
  let title = 'Settings';
  const driver: RecipeDriver = {
    mode: 'dry-run',
    async observe() {
      return { app, title, elements: [{ layer: 'ax', role: 'button', name: 'Display', box: { x: 110, y: 38, w: 20, h: 20 } }] };
    },
    async perform() { title = 'Display'; },
  };
  return runWithRecipe({ goal: say, target_app: app }, {
    store, driver, scenario: run, now: Date.now, planner: async () => ({ ok: true, lines: recording.lines }),
  }).then(() => {
    title = 'Settings';
    const pixels = new Uint8Array(4).fill(opts?.secretFrame ? 255 : 0);
    return {
      instruction: { say, app },
      ref: { graph: id, run, node: 'hand' },
      cardDeps: {
        provider: async () => ({ ok: true, outcome: 'done', result: { lines: recording.lines } }),
        host, focus: { current: () => app },
      },
      replayInput: {
        storeDir, store, driver, recording, seed,
        motionFrame: { app, width: 1, height: 1, pixels, regions: [{ kind: 'field', role: 'password', rect: [0, 0, 1, 1] }] },
      },
      recordingMedia: Buffer.from(`azure-x64-recording-${run}`),
      ...(opts?.failProduct ? {
        runRound: async () => { throw new CoevoProductError(opts.failProduct!, 'Synthetic weave failure'); },
        simkitReplay: async (product, runId) => ({ ok: product === opts.failProduct, mode: 'simkit-replay' as const, runId }),
      } : {}),
    };
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Azure x64 3x consecutive co-evolution rehearsal + 1 backup, with single-product SimKit fallback, RED on secret frame, and invalidation on remote access',
  async run(ctx, runner = runCoevoAzureRehearsal) {
    const root = ctx.universeRoot;
    const ledgerPath = join(root, 'world-ledger.jsonl');
    writeFileSync(ledgerPath, JSON.stringify({
      event: 'world-actor', at: '2026-12-22T00:00:00.000Z', by: 'GUARDIAN',
      actor: {
        id: 'vm:sim-azure-x64', kind: 'vm', mode: 'owner', host: 'sim-azure-x64', registered: true,
        owner: 'GUARDIAN', purpose: 'cloud VM sim-azure-x64', heartbeatSource: 'host-registry',
        meta: { tags: ['arch:x86_64', 'cloud-name:azure', 'experiment:allowed', 'os:windows'], registryState: 'active', registryHealth: 'ready' },
      },
    }) + '\n');
    const head = 'a'.repeat(40);
    try {
      // C1 + U1: 3 consecutive rounds on world-ledger Azure x64 host -> 3 receipts + 1 backup.
      const pass = await runner({
        root: join(root, 'pass'), head, universe: 'test', ledgerPath,
        prepare: attempt => buildAttempt(join(root, 'pass', `prep-${attempt}`), `run-${ctx.seed}-${attempt}`, ctx.seed),
      });
      assert.equal(pass.status, 'pass');
      assert.equal(pass.valid, true);
      assert.equal(pass.host, 'sim-azure-x64');
      assert.equal(pass.attempts.length, 3);
      assert.equal(new Set(pass.attempts.map(a => a.runId)).size, 3);
      assert.ok(pass.recordingBackup && existsSync(pass.recordingBackup.mediaPath));
      assert.equal(pass.recordingBackup.redactionVerified, true);

      // E1a: Single product failure -> only that product substituted with SimKit replay.
      const fallback = await runner({
        root: join(root, 'fallback'), head, universe: 'test', ledgerPath,
        prepare: attempt => buildAttempt(join(root, 'fallback', `prep-${attempt}`), `fb-${ctx.seed}-${attempt}`, ctx.seed,
          attempt === 2 ? { failProduct: 'weave' } : undefined),
      });
      assert.equal(fallback.status, 'pass');
      assert.deepEqual(fallback.attempts[1]?.substitutions, [{ product: 'weave', mode: 'simkit-replay', runId: `fb-${ctx.seed}-2` }]);
      assert.deepEqual(fallback.attempts[0]?.substitutions, []);
      assert.ok(fallback.recordingBackup);

      // E1b: Secret frame appears -> RED, no backup.
      const red = await runner({
        root: join(root, 'red'), head, universe: 'test', ledgerPath,
        prepare: attempt => buildAttempt(join(root, 'red', `prep-${attempt}`), `red-${ctx.seed}-${attempt}`, ctx.seed,
          attempt === 2 ? { secretFrame: true } : undefined),
      });
      assert.equal(red.status, 'red');
      assert.equal(red.attempts.length, 2);
      assert.equal(red.recordingBackup, null);

      // E1c: Remote access during rehearsal -> invalid, no credit, no backup.
      const remote = await runner({
        root: join(root, 'remote'), head, universe: 'test', ledgerPath, remoteAccess: true,
        prepare: attempt => buildAttempt(join(root, 'remote', `prep-${attempt}`), `rem-${ctx.seed}-${attempt}`, ctx.seed),
      });
      assert.equal(remote.status, 'invalid');
      assert.equal(remote.valid, false);
      assert.equal(remote.attempts.length, 0);
      assert.equal(remote.recordingBackup, null);

      ctx.recorder.event('coevo.azure3x.rehearsal', {
        host: pass.host, attempts: pass.attempts.length, backup: Boolean(pass.recordingBackup),
        fallback: fallback.attempts[1]?.substitutions[0]?.product, red: red.status, remote: remote.status,
      });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error), 'Azure 3x rehearsal failed');
    }
  },
}];
