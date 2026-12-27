// MAIN-UNMEASURED-CALLS-IN-FIVE-MINUTES — Main that cannot be measured three times in a row calls OP within five minutes
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { mainVerifier } from '../../../land-graph/train/live.js';
import { refreshMain } from '../../../land-graph/train/main-refresh.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { missionFact } from './GOAL-FLEET-COMMON-RESOURCE-CHECK-V2-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REASON_LINE = 'RATCHET_PREFLIGHT result=unmeasured reason=bundle-fetch-failed';

function setupRepo(repo: string) {
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => {
    const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    if (r.status !== 0) throw Error(`git ${args.join(' ')} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  git('init', '-b', 'main');
  git('config', 'user.email', 'sim@elanous.local');
  git('config', 'user.name', 'Sim');
  writeFileSync(join(repo, 'a.txt'), '0\n');
  git('add', 'a.txt');
  git('commit', '-m', 'base');
  writeFileSync(join(repo, 'a.txt'), '1\n');
  git('add', 'a.txt');
  git('commit', '-m', 'head1');
  const head1 = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/main', head1);
  writeFileSync(join(repo, 'a.txt'), '2\n');
  git('add', 'a.txt');
  git('commit', '-m', 'head2');
  const head2 = git('rev-parse', 'HEAD');
  git('reset', '--hard', head1);
  return { head1, head2, setOriginMain: (sha: string) => git('update-ref', 'refs/remotes/origin/main', sha) };
}

function setupGateHosts(root: string, ledgerFile: string, policyFile: string, nowMs: number) {
  const at = new Date(nowMs).toISOString();
  const hosts = ['gate-a', 'gate-b'] as const;
  recordWorldEvents(hosts.map((host, i) => {
    const f = missionFact(host, nowMs, false);
    const readiness = {
      ...f.readiness!,
      passed: [...(f.readiness?.passed ?? []), 'bun', 'node', 'git', 'repo', 'node_modules', 'ssh', 'tailnet', 'disk', 'memory', 'clock',
        'gate_mirror', 'build_smoke', 'userns', 'tsc_slot', 'root_disk', 'root_scratch', 'data_disk', 'unheld', 'gate_role', 'gate_runtime', 'tailnet_name', 'hq_harvest', 'brain_auth'],
    };
    return {
      event: 'world-actor' as const, at, by: 'loop:guardian',
      actor: {
        id: `host:${host}`, kind: 'host' as const, mode: 'owner' as const, registered: true, host,
        meta: {
          roles: ['gate', 'test-shard'], tags: ['role:gate', 'role:test-shard'], paid: false, health: 'healthy',
          ncpu: 8, load1: i + 1, factsAt: at, memAvailGb: 58, diskFreeMb: 120_000, readiness, capability: f.capability,
        },
      },
    };
  }), ledgerFile);
  writeFileSync(policyFile, JSON.stringify({ hosts: Object.fromEntries(hosts.map(h => [h, { paid: false, preemptible: false }])) }));
  resetResourceFactsCache();
  mkdirSync(join(root, 'land-graph'), { recursive: true });
}

function setupFakeTools(universe: string, seatState: string, modeFile: string) {
  const bin = join(universe, 'bin');
  const tools = join(seatState, 'OP', 'tools');
  mkdirSync(bin, { recursive: true });
  mkdirSync(tools, { recursive: true });
  writeFileSync(join(tools, 'enqueue-ratchet-remote.sh'), '#!/bin/sh\nexit 0\n');
  const scp = join(bin, 'scp');
  writeFileSync(scp, '#!/bin/sh\nexit 0\n');
  chmodSync(scp, 0o755);
  const ssh = join(bin, 'ssh');
  writeFileSync(ssh, `#!/bin/sh
cmd="$*"
case "$cmd" in
  *MemAvailable*) printf "134217728 134217728 0 0\\n"; exit 0 ;;
  *rev-parse*) printf "0000000000000000000000000000000000000000\\n"; exit 0 ;;
esac
printf "RATCHET_READY\\n"
cat >/dev/null
mode=$(cat "${modeFile}")
if [ "$mode" = "green" ]; then
  printf "RATCHET_PREFLIGHT result=passed\\n"
  exit 0
fi
printf "${REASON_LINE}\\n"
exit 2
`);
  chmodSync(ssh, 0o755);
  return bin;
}

function opAlerts(root: string) {
  const db = join(root, 'msg', 'messages.db');
  try {
    const store = openMsgStore(db);
    try { return store.list('OP', 0, 50); }
    finally { store.close(); }
  } catch { return []; }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MAIN-UNMEASURED-CALLS-IN-FIVE-MINUTES',
    title: 'Main that cannot be measured three times in a row calls OP within five minutes',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'state');
      const repo = join(ctx.universeRoot, 'repo');
      const seatState = join(ctx.universeRoot, 'seat-state');
      const modeFile = join(ctx.universeRoot, 'mode');
      const ledgerFile = join(ctx.universeRoot, 'world.jsonl');
      const policyFile = join(ctx.universeRoot, 'policy.json');
      const keys = ['PATH', 'RESOURCE_FACTS_LEDGER', 'RESOURCE_FACTS_POLICY', 'ELANOUS_SEAT_STATE'] as const;
      const saved = keys.map(k => process.env[k]);
      const baseMs = Date.parse('2026-12-25T10:00:00Z');
      let now = new Date(baseMs);
      try {
        const { head1, head2, setOriginMain } = setupRepo(repo);
        setupGateHosts(root, ledgerFile, policyFile, Date.now());
        const bin = setupFakeTools(ctx.universeRoot, seatState, modeFile);
        process.env.PATH = `${bin}:${saved[0] ?? ''}`;
        process.env.RESOURCE_FACTS_LEDGER = ledgerFile;
        process.env.RESOURCE_FACTS_POLICY = policyFile;
        process.env.ELANOUS_SEAT_STATE = seatState;
        resetResourceFactsCache();

        const runCheck = async (mode: 'green' | 'unmeasured', secOffset: number) => {
          now = new Date(baseMs + secOffset * 1000);
          writeFileSync(modeFile, mode);
          const v = mainVerifier(root, [], repo);
          await refreshMain(root, { ...v, ready: () => true, clock: () => now });
        };

        // E1 part 1: one unmeasured run between two measured ones sends nothing.
        await runCheck('green', 0);
        await runCheck('unmeasured', 301);
        if (opAlerts(root).length !== 0) return simWorldFailure('Single unmeasured run should not alert OP');
        await runCheck('green', 302);
        if (opAlerts(root).length !== 0) return simWorldFailure('Unmeasured run between two measured runs should not alert OP');

        // Capture the boundary so the isolated failure cannot count towards the consecutive run.
        const beforeConsecutive = readFileSync(join(root, 'land-graph', 'train.jsonl'), 'utf8').trim().split('\n').length;

        // C1 + U1: three consecutive unmeasured runs within seconds (rc 2 on two servers) call OP within 5 minutes with server reason line.
        const consecutiveStartedAt = baseMs + 603 * 1000;
        const consecutiveWallStartedAt = performance.now();
        await runCheck('unmeasured', 603);
        await runCheck('unmeasured', 604);
        if (opAlerts(root).length !== 0) return simWorldFailure('Two unmeasured runs should not alert OP yet');
        await runCheck('unmeasured', 605);
        const consecutiveAttempts = readFileSync(join(root, 'land-graph', 'train.jsonl'), 'utf8').trim().split('\n')
          .slice(beforeConsecutive)
          .map(line => JSON.parse(line) as { event?: string; rc?: number; verdict?: string; reason?: string })
          .filter(row => row.event === 'train.shard-attempt');
        if (consecutiveAttempts.length !== 3 || !consecutiveAttempts.every(row => row.rc === 2 && row.verdict === 'unmeasured' && row.reason === REASON_LINE)) {
          return simWorldFailure(`Expected 3 consecutive rc 2 unmeasured attempts with the server reason, got ${JSON.stringify(consecutiveAttempts)}`);
        }
        const afterThree = opAlerts(root);
        const elapsedMs = now.getTime() - consecutiveStartedAt + (performance.now() - consecutiveWallStartedAt);
        if (elapsedMs > 5 * 60 * 1000) return simWorldFailure(`Expected OP alert within 300000ms of first consecutive unmeasured run, observed ${elapsedMs.toFixed(0)}ms`);
        if (afterThree.length !== 1) return simWorldFailure(`Expected 1 OP alert after 3 unmeasured runs, got ${afterThree.length}`);
        if (!afterThree[0]!.body.includes(REASON_LINE)) {
          return simWorldFailure(`Expected OP alert to include server reason line "${REASON_LINE}", got "${afterThree[0]!.body}"`);
        }

        // E1 part 2: a long outage (including a moved main) sends one alert, not one per run.
        setOriginMain(head2);
        for (let s = 606; s <= 612; s++) await runCheck('unmeasured', s);
        const afterOutage = opAlerts(root);
        if (afterOutage.length !== 1) return simWorldFailure(`Expected 1 OP alert for long outage, got ${afterOutage.length}`);

        // Ledger must preserve the server reason line on unmeasured train.shard-attempt rows.
        const trainLedger = readFileSync(join(root, 'land-graph', 'train.jsonl'), 'utf8')
          .trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as { event?: string; verdict?: string; reason?: string });
        const unmeasuredRows = trainLedger.filter(r => r.event === 'train.shard-attempt' && r.verdict === 'unmeasured');
        if (unmeasuredRows.length < 3) return simWorldFailure(`Expected >= 3 unmeasured ledger rows, got ${unmeasuredRows.length}`);
        if (!unmeasuredRows.every(r => r.reason === REASON_LINE)) {
          return simWorldFailure(`Expected all unmeasured ledger rows to preserve "${REASON_LINE}", got ${JSON.stringify(unmeasuredRows.slice(0, 3))}`);
        }

        ctx.recorder.event('main.unmeasured.alert', {
          alerts: afterOutage.length,
          reason: REASON_LINE,
          heads: [head1.slice(0, 12), head2.slice(0, 12)],
          ledgerRows: unmeasuredRows.length,
        });
        return { ok: true };
      } finally {
        keys.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; });
        resetResourceFactsCache();
      }
    },
  },
];
