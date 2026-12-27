import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { spawnHand, stopHand, type SpawnDeps } from '../../../kit/hand-spawn/live.js';
import { handsModelsFrom, loadHandSpawnPolicy } from '../../../kit/hand-spawn/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STOPPED-HAND-LEAVES-NO-ROW-BEHIND',
  title: 'Stopping a synthetic hand restores its federation changes without losing other work',
  async run(ctx) {
    const policy = loadHandSpawnPolicy();
    const hands = handsModelsFrom({ models: { demo: { provider: 'local', model: 'tiny' } } });
    const configured = { ...policy, models: { ...policy.models, demo: { runtime: 'eln' as const, runtimes: ['eln' as const], hands: 'demo', prefix: 'HAND-D', pad: 2 } } };
    const original = 'seats:\n  OP: # keep\n    host: hq\nspaces:\n  HND:\n    seats:\n      - OP\n';
    const checks: Record<string, boolean> = {};
    for (const mode of ['roundtrip', 'shared', 'edited', 'preexisting'] as const) {
      const path = join(ctx.universeRoot, `${mode}.yaml`);
      const before = mode === 'preexisting' ? 'hosts:\n  sim-host: { ssh: sim-host } # human\n' + original : original;
      writeFileSync(path, before);
      let rows: Array<{ address: string; host?: string; target?: string }> = [];
      const deps: SpawnDeps = {
        elsBin: 'els', elnBin: 'eln', elsTarget: () => true,
        run(argv, stdin) {
          if (argv[0] === 'ssh' && stdin?.includes('HANDSPAWN-PROBE')) return { status: 0, stdout: 'HANDSPAWN-PROBE ' + JSON.stringify({ platform: 'linux', home: '/tmp/sim', cores: 32, memMb: 131072, eln: true, shellKeyEnv: [] }), stderr: '' };
          if (argv[0] === 'ssh' && stdin?.includes('HANDSPAWN-PREP-OK')) return { status: 0, stdout: 'HANDSPAWN-PREP-OK', stderr: '' };
          if (argv[0] === 'ssh' && argv.includes('cat')) return { status: 0, stdout: 'ok 1796194305\n', stderr: '' };
          if (argv[1] === 'new') return { status: 0, stdout: '{"address":"sim-host:w1/t1/p1"}', stderr: '' };
          return { status: 0, stdout: '', stderr: '' };
        },
        sleep: async () => {}, now: () => 1000000, log: () => {}, hqSsh: () => 'hq', gateDomain: () => undefined, hqSeatsRoot: () => '/tmp/sim',
        registry: { rows: () => rows, bind: (address, host, target) => { rows.push({ address, host, target }); }, remove: seat => { rows = rows.filter(r => r.address !== seat); } },
        federation: { read: () => readFileSync(path, 'utf8'), write: text => writeFileSync(path, text), lint: async () => [] },
        panes: async () => [], readScreen: async () => '› ready', screenClass: () => null, workEvents: () => [], paceById: () => ({}), codexAccountOrder: () => [], releaseCell: async () => 'released',
      };
      const started = await spawnHand({ host: 'sim-host', model: 'demo', claimWaitMin: 0 }, configured, hands, deps, () => '', () => 'true');
      if (mode === 'shared') writeFileSync(path, readFileSync(path, 'utf8').replace('seats:\n  OP:', 'seats:\n  OTHER:\n    host: sim-host\n  OP:'));
      if (mode === 'edited') writeFileSync(path, readFileSync(path, 'utf8') + '# human addition\n');
      const stopped = await stopHand({ seat: started.seat ?? 'HAND-D01' }, configured, deps);
      const after = readFileSync(path, 'utf8');
      const doc = parse(after);
      checks[mode] = started.outcome === 'spawned' && stopped.outcome === 'stopped' && (mode === 'shared'
        ? !!doc.hosts?.['sim-host'] && doc.seats?.OTHER?.host === 'sim-host'
        : mode === 'edited' ? after === before + '# human addition\n' : after === before);
      ctx.recorder.event('hand-cycle', { mode, started: started.outcome, detail: started.line, stopped: stopped.outcome, ok: checks[mode] });
    }
    const failed = Object.keys(checks).filter(k => !checks[k]);
    return failed.length ? simWorldFailure('hand cycle failed: ' + failed.join(', ')) : { ok: true };
  },
}];
