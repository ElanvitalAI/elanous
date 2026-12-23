import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { CODEX_OWNER_MIRROR_RELATIVE_PATH } from '../../../oauth/codex-owner-mirror.js';
import { loadSubagentScaleOutPolicy } from '../../../worker/subagent-scale-out.js';
import { runRemoteWithRedispatch } from '../../../worker/subagent-overflow.js';
import type { SimWorldScenario } from '../types.js';
import { simPolicy, universeWorld } from './remote-test-universe.js';

const configSync = resolve(import.meta.dir, '../../../cli/config-test-sync.ts');
const policyRoot = (home: string, path: string) => path.replace(/^~\//, `${home}/`);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REMOTE-CHILD-TEST-UNIVERSE-3',
  title: 'Remote startup pins the tree, isolates state and records recovery or failure',
  async run(ctx) {
    const world = universeWorld();
    try {
      const [first, second] = Object.keys(world.homes) as [string, string];
      const policy = simPolicy(world.github);
      const entry = join(world.tree, 'bin', 'elanous.mjs');
      mkdirSync(dirname(entry));
      // The startup fixture invokes real config materialization against synthetic worker homes.
      writeFileSync(entry, `
        import { execFileSync } from 'node:child_process';
        import { join } from 'node:path';
        import { existsSync } from 'node:fs';
        import { runConfigSyncTest } from ${JSON.stringify(configSync)};
        const root = process.env.ELANOUS_STATE_DIR;
        if (process.argv.includes('sync-test')) process.exit(runConfigSyncTest({ stateDir: root, json: true }));
        if (!existsSync(join(root, 'config.json'))) process.exit(2);
        console.log(JSON.stringify({reply: execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim()}));
      `);
      world.git(world.tree, 'add', 'bin');
      world.git(world.tree, 'commit', '-m', 'startup fixture');
      world.git(world.tree, 'push', 'origin', 'main');
      const head = world.git(world.tree, 'rev-parse', 'HEAD');
      for (const home of Object.values(world.homes)) {
        const mirror = join(home, '.elanous', CODEX_OWNER_MIRROR_RELATIVE_PATH);
        mkdirSync(dirname(mirror), { recursive: true });
        writeFileSync(mirror, '{"version":1,"providers":{}}');
        writeFileSync(join(home, '.elanous', 'config.json'), '{}');
      }

      const envelope = { taskId: ctx.scenarioId, description: '', prompt: '', subagentType: 'command', depth: 0,
        argv: ['eln', 'probe'] } as const;
      const require = (ok: unknown, reason: string): void => { if (!ok) throw new Error(reason); };
      for (const kind of ['prod', 'test', 'sim'] as const) {
        const cap = world.capture(kind);
        const result = await world.port(() => cap).runRemote({ ...envelope, universe: cap.stamp }, first, 'child-harness');
        const receipt = world.logs.at(-1);
        const lines = receipt?.lines as string[];
        const identity = `kind=${kind} head=${head}`;
        ctx.recorder.event('startup', { receipt });
        require(result.output === head && receipt?.ok === true && receipt.kind === kind
          && receipt.headSha === head && receipt.configDirId === cap.stamp.configDirId, `Envelope or result mismatch for ${kind}`);
        require(lines.some(line => line.startsWith(`run ${identity} base=${head} patch=none config=${cap.stamp.configDirId} state=`))
          && lines.includes(`credential-mirror ${identity} config=${cap.stamp.configDirId} status=available`)
          && world.stateRoots(first).length === 0, `Startup, credential mirror, or state mismatch for ${kind}`);
      }

      const port = world.port(world.capture);
      const run = (host: string) => port.runRemote(envelope, host, 'child-harness');
      const cache = join(policyRoot(world.homes[first]!, policy.cacheDir), head);
      writeFileSync(join(cache, 'app.txt'), 'mismatch');
      world.git(cache, 'commit', '-am', 'mismatched cache');
      const repaired = await run(first);
      const repair = world.logs.at(-1);
      const lines = repair?.lines as string[];
      const fetchIndex = lines.indexOf(`cache-fetch ${head}`);
      ctx.recorder.event('cache-repair', { receipt: repair });
      require(repaired.output === head && lines[0]?.startsWith('cache-mismatch ')
        && fetchIndex > 0 && lines.findIndex(line => line.startsWith(`run kind=test head=${head} `)) > fetchIndex, 'Cache repair ordering mismatch');

      world.offline.add(first);
      const reassigned = await runRemoteWithRedispatch({
        env: envelope, first: { host: first, target: 'child-harness' }, policy: loadSubagentScaleOutPolicy(),
        hosts: () => port.hosts(), runRemote: (_env, host) => run(host),
      });
      const attempts = world.logs.slice(-2);
      ctx.recorder.event('reassignment', { attempts, reassigned });
      require(reassigned.kind === 'result' && reassigned.redispatches === 1 && reassigned.ranOn === second
        && reassigned.result.ok && reassigned.result.output === head
        && attempts[0]?.host === first && attempts[0].exit === 255 && attempts[0].ok === false
        && attempts[1]?.host === second && attempts[1].ok === true, 'Host reassignment did not complete');

      const refuse = async (event: string, marker: string) => {
        const result = await run(second).then(() => 'unexpected success', (error: unknown) => String(error));
        const receipt = world.logs.at(-1);
        const lines = receipt?.lines as string[];
        ctx.recorder.event(event, { receipt, result });
        require(result.includes(marker) && receipt?.ok === false && receipt.exit === policy.exit.credentialMirrorFailed && lines.some(line => line.startsWith(marker))
          && !lines.some(line => line.startsWith('run ')), `Missing unsuccessful execution record for ${event}`);
      };
      const home = world.homes[second]!;
      writeFileSync(join(home, '.elanous', 'config.json'), '{');
      await refuse('config-failure', 'credential-mirror failed');
      writeFileSync(join(home, '.elanous', 'config.json'), '{}');
      const blockedState = join(home, 'blocked-state');
      writeFileSync(blockedState, 'not a directory');
      const blockedPort = world.port(world.capture, { ...policy, stateRootDir: blockedState });
      const stateResult = await blockedPort.runRemote(envelope, second, 'child-harness')
        .then(() => 'unexpected success', (error: unknown) => String(error));
      const receipt = world.logs.at(-1);
      ctx.recorder.event('state-failure', { receipt, result: stateResult });
      require(stateResult.includes('state-write-failed') && receipt?.ok === false && receipt.exit === 1
        && JSON.stringify(receipt.lines) === '["state-write-failed"]', 'Missing unsuccessful state-write execution record');
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'Remote startup contract failed', diff: String(error) };
    } finally {
      world.done();
    }
  },
}];
