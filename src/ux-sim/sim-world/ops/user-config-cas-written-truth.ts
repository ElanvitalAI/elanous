// USER-CONFIG-CAS-WRITTEN-TRUTH — CAS write reports written-but-not-finalized when rename succeeds and directory fsync fails
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { podPoolGateLever, type GateState, type PoolGatePorts } from '../../../kit/elan-organ/guardian-pod-pool-gate.js';
import { casUserConfigPath } from '../../../user-config/cas.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'USER-CONFIG-CAS-WRITTEN-TRUTH',
    title: 'CAS write reports written-but-not-finalized when rename succeeds and directory fsync fails',
    async run(ctx) {
      // Use /tmp so test-write-guard does not mistake a host TMPDIR under ~/.elanous/elans/runs for the operational root.
      const dir = mkdtempSync(join('/tmp', 'cas-truth-'));
      try {
        const cfgPath = join(dir, 'config.json');
        const before = 'base:1,a@alpha:3#reg';
        const after = 'base:1,a@alpha:0#reg';
        writeFileSync(cfgPath, JSON.stringify({ harness: { podPool: before } }, null, 2));

        // 1) Rename succeeds, directory fsync fails -> must report "written but not finalized", not "nothing written"
        const r1 = casUserConfigPath({
          path: cfgPath,
          key: 'harness.podPool',
          expected: before,
          next: after,
          fsyncDir: () => { throw new Error('EIO: dir fsync failed'); },
        });
        const onDisk1 = (JSON.parse(readFileSync(cfgPath, 'utf8')) as { harness: { podPool: string } }).harness.podPool;
        const casTruthOk = !r1.ok && r1.wrote === true && r1.current === after
          && r1.line.includes('written but not finalized') && !r1.line.includes('nothing written')
          && onDisk1 === after;

        // 2) Pre-rename mismatch -> nothing written
        const r2 = casUserConfigPath({
          path: cfgPath,
          key: 'harness.podPool',
          expected: before,
          next: 'base:1,a@alpha:9#reg',
        });
        const mismatchOk = !r2.ok && r2.wrote === false && r2.line.includes('nothing written');

        // 3) Caller (podPoolGateLever) recognizes the configuration changed despite finalization failure
        const cfg2 = join(dir, 'config-lever.json');
        writeFileSync(cfg2, JSON.stringify({ harness: { podPool: before } }, null, 2));
        let state: GateState = { memory: {}, cred: {} };
        const ports: PoolGatePorts = {
          credCacheMin: 30,
          readSpec: () => (JSON.parse(readFileSync(cfg2, 'utf8')) as { harness: { podPool: string } }).harness.podPool,
          probe: (host, spec) => ({ name: host ?? 'local', spec, registryOk: host === null, imageTagPresent: true, credCall: 'ok' }),
          evaluate: probes => ({ green: Object.fromEntries(probes.map(p => [p.name, p.registryOk])), cred: {} }),
          readState: () => state,
          writeState: s => { state = s; return true; },
          card: () => true,
          casSpec: (expected, next) => {
            const r = casUserConfigPath({
              path: cfg2,
              key: 'harness.podPool',
              expected,
              next,
              lock: fn => fn(),
              fsyncDir: () => { throw new Error('EIO: dir fsync failed'); },
            });
            if (!r.wrote) return { wrote: false, readbackMatch: false, line: r.line };
            const cur = (JSON.parse(readFileSync(cfg2, 'utf8')) as { harness: { podPool: string } }).harness.podPool;
            return { wrote: true, readbackMatch: cur === next, line: r.line };
          },
        };
        const lever = podPoolGateLever(ports, new Date('2026-12-22T00:00:00Z'));
        lever.snapshot();
        const pullRes = lever.pull({ record: () => true });
        const onDisk2 = (JSON.parse(readFileSync(cfg2, 'utf8')) as { harness: { podPool: string } }).harness.podPool;
        const callerOk = pullRes.ok === true && onDisk2 === after && (state.writes?.length ?? 0) === 1;

        const completed = (casTruthOk ? 1 : 0) + (mismatchOk ? 1 : 0) + (callerOk ? 1 : 0);
        ctx.recorder.event('cas-written-truth', { casTruthOk, mismatchOk, callerOk, r1Line: r1.line, pullWhy: pullRes.why });
        ctx.recorder.event('simkit.metric', { tasks: 3, completed, hints: 0, calls: 3, costUsd: 0, timeMs: 1 });

        if (!casTruthOk || !mismatchOk || !callerOk) {
          const diff = `casTruthOk=${casTruthOk} mismatchOk=${mismatchOk} callerOk=${callerOk} r1=${r1.line}`;
          return simWorldFailure(diff, diff);
        }
        return { ok: true };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  },
];
