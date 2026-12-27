import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sanitizeSourceTreeAsync } from '../../../kit/remote-hand/cloud-vm-ready.js';
import { onboardHostAsync } from '../../../res-graphs/onboard-door.js';
import { nodeFacts, nodeGuard, nodeLaunch, runSpotNode, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const until = async (what: () => boolean, limit = 400) => {
  for (let i = 0; i < limit && !what(); i++) await Bun.sleep(10);
  return what();
};

// Different completion orders exercise the shipped launch dispatch, not a copy of launch logic.
async function handoffCase(dir: string, held: string) {
  const w = spotWorld(dir, {
    gateMinutes: 9, firstTries: 9,
    stageSlots: () => ({ stages: { land: { blocked: 'host-room', cap: 1, kpi: { waitPerSlot: 42 } } } }),
  });
  let release!: () => void;
  const barrier = new Promise<void>(done => { release = done; });
  const observed: string[] = [];
  const hosts = [1, 2, 3, 4].map(n => `spot-aws-sim-${n}`);
  try {
    w.setPressure(true);
    const base = w.deps();
    const d: SpotDeps = {
      ...base,
      startPrepare: () => {
        const request = JSON.parse(readFileSync(join(w.root, 'spot-workers/prepare-wanted.json'), 'utf8')) as { host?: string };
        observed.push(request.host ?? '');
      },
      spotAsync: async (step, host, offer) => {
        if (step === 'launch' && host === held) await barrier;
        return base.spotAsync!(step, host, offer);
      },
    };
    await runSpotNode('facts', d);
    await runSpotNode('guard', d);
    const pending = runSpotNode('launch', d);
    const others = hosts.filter(h => h !== held);
    const joined = await until(() => others.every(h => w.fleet().workers.find(x => x.host === h)?.state === 'joining'));
    const beforeRelease = [...observed].sort();
    release();
    const result = await pending;
    return { joined, beforeRelease, afterRelease: [...observed].sort(), last: observed.at(-1), result: result.outcome, hosts, others };
  } finally {
    release();
    w.restoreEnv();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-PREPARES-ITSELF',
  title: 'Each handed-over spot calls prepare immediately and source checks run concurrently',
  async run(ctx) {
    const dir = ctx.universeRoot;
    mkdirSync(dir, { recursive: true });
    const w = spotWorld(join(dir, 'launch'), {
      gateMinutes: 9,
      firstTries: 9,
      stageSlots: () => ({ stages: { land: { blocked: 'host-room', cap: 1, kpi: { waitPerSlot: 42 } } } }),
    });
    let openLaunch!: () => void;
    const lateLaunch = new Promise<void>(done => { openLaunch = done; });
    const savedPath = process.env.PATH;
    try {
      w.setPressure(true);
      const base = w.deps(), plain = base.spotAsync!.bind(base);
      const [first, second, third, late] = [1, 2, 3, 4].map(n => `spot-aws-sim-${n}`) as [string, string, string, string];
      let prepareCalls = 0;
      const preparedHosts: string[] = [];
      // The launch callback can change this count while nodeLaunch is awaited.
      const countPrepareCalls = () => prepareCalls;
      const d: SpotDeps = {
        ...base,
        startPrepare: () => {
          prepareCalls++;
          const request = JSON.parse(readFileSync(join(w.root, 'spot-workers/prepare-wanted.json'), 'utf8')) as { host?: string };
          preparedHosts.push(request.host ?? '');
        },
        spotAsync: async (step, host, offer) => {
          if (step === 'launch' && host === late) await lateLaunch;
          return plain(step, host, offer);
        },
      };
      await nodeFacts(d);
      nodeGuard(d);
      const launching = nodeLaunch(d);
      const state = (host: string) => w.fleet().workers.find(x => x.host === host)?.state;
      const readyToJoin = await until(() => state(first) === 'joining' && state(second) === 'joining' && state(third) === 'joining');
      if (!readyToJoin) return simWorldFailure('first three spots did not reach joining while fourth held', JSON.stringify(w.fleet().workers));
      const wanted = JSON.parse(readFileSync(join(w.root, 'spot-workers/prepare-wanted.json'), 'utf8')) as { host?: string };
      ctx.recorder.event('spot.prepare.handoff', { prepareCalls, wantedHost: wanted.host, lateState: state(late) });
      if (prepareCalls !== 3) {
        return simWorldFailure(`expected startPrepare called once per handed-over spot (3), got ${prepareCalls}`);
      }
      if (JSON.stringify([...preparedHosts].sort()) !== JSON.stringify([first, second, third].sort())) {
        return simWorldFailure('C1: first three handed-over hosts must each trigger preparation before the fourth launch', JSON.stringify(preparedHosts));
      }
      if (!wanted.host?.startsWith('spot-aws-sim-')) {
        return simWorldFailure('prepare-wanted.json missing handed-over host', JSON.stringify(wanted));
      }
      openLaunch();
      const launchOut = await launching;
      if (launchOut.outcome !== 'ok') return simWorldFailure('nodeLaunch failed', JSON.stringify(launchOut));
      if (countPrepareCalls() !== 4) {
        return simWorldFailure(`expected startPrepare called for fourth spot (4), got ${prepareCalls}`);
      }

      if (preparedHosts[3] !== late) {
        return simWorldFailure('C1: fourth handed-over host must trigger its own preparation', JSON.stringify(preparedHosts));
      }

      const e1 = await handoffCase(join(dir, 'held-first'), first);
      if (!e1.joined || e1.result !== 'ok' || JSON.stringify(e1.beforeRelease) !== JSON.stringify(e1.others.sort()) ||
          JSON.stringify(e1.afterRelease) !== JSON.stringify(e1.hosts.sort()) || e1.last !== first) {
        return simWorldFailure('E1: each host must trigger its own preparation even when the first launch finishes last', JSON.stringify(e1));
      }
      const u1 = await handoffCase(join(dir, 'held-second'), second);
      if (!u1.joined || u1.result !== 'ok' || JSON.stringify(u1.beforeRelease) !== JSON.stringify(u1.others.sort()) ||
          JSON.stringify(u1.afterRelease) !== JSON.stringify(u1.hosts.sort()) || u1.last !== second) {
        return simWorldFailure('U1: shipped launch dispatch must prepare each handed-over host with the second launch held', JSON.stringify(u1));
      }

      // Packs start on watch, not on report.
      const made: string[][] = [];
      const packDeps: SpotDeps = {
        ...base,
        hqSha: () => 'a'.repeat(40),
        packMakers: () => ['fixed-1'],
        packsDone: () => false,
        makePacks: (hosts: readonly string[]) => { made.push([...hosts]); },
      };
      await runSpotNode('report', packDeps);
      if (made.length !== 0) return simWorldFailure('report started packs unexpectedly', JSON.stringify(made));
      await runSpotNode('watch', packDeps);
      if (JSON.stringify(made) !== JSON.stringify([['fixed-1']])) {
        return simWorldFailure('watch did not start packs before first launch', JSON.stringify(made));
      }

      // Source checks run concurrently across spots prepared in one process via onboardHostAsync -> sanitizeSourceTreeAsync.
      const binDir = join(dir, 'bin');
      const onboardRoot = join(dir, 'onboard');
      const ledgerPath = join(dir, 'world-ledger.json');
      mkdirSync(binDir, { recursive: true });
      mkdirSync(onboardRoot, { recursive: true });
      writeFileSync(ledgerPath, JSON.stringify({ hosts: {} }));
      const sshBin = join(binDir, 'ssh');
      writeFileSync(sshBin, '#!/bin/bash\ncat > /dev/null\nsleep 0.5\necho source-tree-fresh\n');
      chmodSync(sshBin, 0o755);
      process.env.PATH = `${binDir}:${savedPath ?? ''}`;

      const detect = JSON.stringify({ os: 'linux', cpus: 8, ramGiB: 32, container: 'none', wsl: false });
      const smokeOut = JSON.stringify({ task: `SPOT_TASK sha=${'a'.repeat(40)} secs=1 rc=0` });
      const actuate = async (step: string) => ({
        status: 0,
        stdout: step === 'detect' ? detect : step === 'smoke' ? smokeOut : 'ok',
        stderr: '',
      });
      let ticks = 0;
      let ticking = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const scheduleTick = () => {
        timer = setTimeout(() => {
          if (!ticking) return;
          ticks++;
          scheduleTick();
        }, 50);
      };
      scheduleTick();
      const began = performance.now();
      const outcomes = await (async () => {
        try {
          return await Promise.all(['spot-src-1', 'spot-src-2', 'spot-src-3'].map(h =>
            onboardHostAsync(onboardRoot, h, { requester: 'guardian-spot', reason: 'spot' }, {
              actuate,
              now: w.now,
              smokePr: 'spot-task',
              spot: true,
              sourceTree: host => sanitizeSourceTreeAsync(host, 'linux', undefined, undefined, 'a'.repeat(40)),
              registryHealth: () => ({ ok: true, detail: 'healthy' }),
              registryLedgerPath: ledgerPath,
            }),
          ));
        } finally {
          ticking = false;
          if (timer) clearTimeout(timer);
        }
      })();
      const elapsedMs = performance.now() - began;
      ctx.recorder.event('spot.prepare.source_tree', {
        outcomes: outcomes.map(o => o.outcome),
        elapsedMs: Math.round(elapsedMs),
        ticks,
      });
      if (outcomes.some(o => o.outcome !== 'registered')) {
        return simWorldFailure('onboardHostAsync failed', JSON.stringify(outcomes));
      }
      if (elapsedMs >= 1300 || ticks <= 3) {
        return simWorldFailure(`source checks did not run concurrently (elapsedMs=${Math.round(elapsedMs)}, ticks=${ticks})`);
      }
      return { ok: true };
    } finally {
      openLaunch();
      process.env.PATH = savedPath;
      w.restoreEnv();
    }
  },
}];
