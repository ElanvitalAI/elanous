// TRAIN-PRETSC-ROOM: exercise the live freshness port; only host probes and the external runner are fake.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { livePaths, livePorts } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { refuseProductionLedgerWriteInTest } from '../../../harness/ledger-write-guard.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

async function runRoom(ctx: Parameters<SimWorldScenario['run']>[0], mode: 'normal' | 'duplicate' | 'unknown') {
    // A verifier may put its TMPDIR beneath the operational root, where test ledger writes are correctly refused.
    const proposedRoot = join(ctx.universeRoot, `pretsc-room-${mode}`);
    const isolated = refuseProductionLedgerWriteInTest(join(proposedRoot, 'land-graph'), 'resource-ledger')
      ? mkdtempSync('/tmp/train-pretsc-room-') : null;
    const root = join(isolated ?? ctx.universeRoot, `pretsc-room-${mode}`);
    const bin = join(root, 'bin'), log = join(root, 'events');
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(root, 'tools'), { recursive: true });
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    const file = (path: string, text: string) => { writeFileSync(path, text); chmodSync(path, 0o755); };
    file(join(bin, 'ssh'), `#!/bin/bash\nn=$#; case "\${@:$n}" in *'c|go) --noEmit'*) echo 0;; *) printf '67108864\\n62914560\\n0\\n0\\n';; esac\n`);
    file(join(bin, 'zsh'), '#!/bin/bash\nexec bash "$@"\n');
    file(join(root, 'tools/enqueue-tsc-preflight.sh'), `h="\${LAND_TSC_HOSTS%% *}"; d="${root}/in-$h"\nif mkdir "$d" 2>/dev/null; then echo "start $h $1" >> "${log}"; sleep 0.2; echo "end $h" >> "${log}"; rmdir "$d"; else echo "shared $h" >> "${log}"; fi\necho "TSC_PREFLIGHT result=ok host=$h"\n`);
    const env: Record<string, string> = { RESOURCE_FACTS_LEDGER: join(root, 'world'), RESOURCE_FACTS_POLICY: join(root, 'absent'), ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', PATH: `${bin}:${process.env.PATH}` };
    const saved = Object.keys(env).map(k => [k, process.env[k]] as const);
    Object.assign(process.env, env); resetResourceFactsCache();
    try {
      const hosts = ['sim-slot-a', 'sim-slot-b', 'sim-slot-c'], at = new Date().toISOString();
      // 3f9f1ab4a8: the tsc lane requires a measured gate_mirror before shard work.
      recordWorldEvents(hosts.map(host => ({ event: 'world-actor' as const, at, by: 'loop:guardian', actor: { id: 'host:' + host, kind: 'host' as const, host, mode: 'owner' as const, registered: true, owner: 'RES', meta: { roles: ['gate'], preemptible: false, health: 'healthy', registryHealth: 'ready', factsAt: at, ncpu: 32, load1: 0, readiness: { at, verdict: 'ready', passed: ['base', 'pty_spawn', 'gate_mirror'], failed: [] }, diskFreeMb: 65536, capacity: { memGb: 64 }, memAvailGb: 60 } } })), env.RESOURCE_FACTS_LEDGER);
      const policy = parseLandTrainPolicy(readFileSync(join(process.cwd(), 'graphs/policies/land-train.yaml'), 'utf8'));
      policy.check.tscHosts = hosts.join(' ');
      policy.freshness.pretscHostFit = { ...policy.freshness.pretscHostFit!, waitPollSec: 0.05 };
      const ports = livePorts(policy, { ...livePaths(), stateRoot: root, tools: join(root, 'tools'), ledgerFile: join(root, 'land-graph/train.jsonl') }, () => {});
      const results = await Promise.all(Array.from({ length: 10 }, (_, i) => ports.freshness!.pretsc({ pr: i === 9 && mode !== 'normal' ? (mode === 'duplicate' ? 1 : 0) : i + 1, head: String(i + 1).padStart(40, '0'), files: ['a.ts'] } as never, 'c'.repeat(40), 'd'.repeat(40))));
      const rows = readFileSync(log, 'utf8').trim().split('\n');
      let running = 0, peak = 0;
      for (const row of rows) { if (row.startsWith('start ')) running++; if (row.startsWith('end ')) running--; peak = Math.max(peak, running); }
      const cars = rows.filter(r => r.startsWith('start ')).map(r => r.split(' ')[2]);
      const checked = cars.length;
      const checks = { peakAtMostThree: peak <= 3 && peak > 0, noSharedHost: !rows.some(r => r.startsWith('shared ')), allTenChecked: checked === 10 && Array.from({ length: 10 }, (_, i) => String(i + 1)).every(car => cars.filter(actual => actual === car).length === 1) && results.length === 10 && results.every(r => r.verdict === 'green'), allReleased: running === 0 };
      ctx.recorder.event('train-pretsc-room', { mode, peak, checked, cars, checks });
      return { checks, rows, results };
    } finally {
      for (const [k, v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v;
      resetResourceFactsCache();
      if (isolated) rmSync(isolated, { recursive: true, force: true });
    }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-PRETSC-ROOM',
  title: 'Ten cars share three pre-tsc slots',
  async run(ctx) {
    const room = await runRoom(ctx, 'normal');
    if (!Object.values(room.checks).every(Boolean)) return simWorldFailure('pre-tsc room violated', JSON.stringify(room));
    return { ok: true };
  },
}, {
  id: 'GOAL-LAND-REPAIR-51482-PROOF',
  title: 'Every car reaches the pre-tsc runner exactly once',
  async run(ctx) {
    for (const mode of ['normal', 'duplicate', 'unknown'] as const) {
      const room = await runRoom(ctx, mode);
      const { allTenChecked, ...otherChecks } = room.checks;
      if (allTenChecked !== (mode === 'normal') || !Object.values(otherChecks).every(Boolean) || room.results.length !== 10 || !room.results.every(r => r.verdict === 'green')) {
        return simWorldFailure(`pre-tsc car identity proof failed: ${mode}`, JSON.stringify(room));
      }
    }
    return { ok: true };
  },
}];
