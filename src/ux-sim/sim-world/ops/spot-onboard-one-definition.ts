// S2 — the SSH device has eln and bun. The registry, door, verdict ledger and next world reading are real.
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { join } from 'node:path';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { eligibility, resourceFacts, ROUTE_PURPOSES } from '../../../kit/resource-facts/index.js';
import { liveOnboardKind, loadOnboardDone, onboardSpec, withOnboardCheck } from '../../../kit/onboard-done/index.js';
import { calm } from '../../../kit/res-organs/world-scenes.js';
import { runDoor, worldRows } from '../../../kit/res-organs/world-rows.js';
import { liveHostViews, loadWorldRowsPolicy } from '../../../kit/res-organs/world-rows-live.js';
import { HOST_DOCTOR_CHECKS } from '../../../fleet/host-doctor.js';
import { loadHandSpawnPolicy, preflight } from '../../../kit/hand-spawn/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-ONBOARD-ONE-DEFINITION',
  title: 'S2 relay onboarding succeeds without local credentials and unmeasured hosts stay outside lanes',
  async run(ctx) {
    const root = ctx.universeRoot;
    const ledger = join(root, 'events.jsonl');
    const base = calm();
    const at = new Date(base.nowMs).toISOString();
    const host = 'spot-s2';
    const cold = 'spot-unmeasured';
    recordWorldEvents([host, cold, 'vm-relay'].map(name => ({
      event: 'world-actor' as const, at, by: 'loop:guardian',
      actor: { id: 'host:' + name, kind: 'host' as const, mode: 'owner' as const, registered: true, host: name, owner: 'RES',
        meta: { roles: ['test', 'gate', 'hand', 'review', 'burst'], tags: ['billing:spot'], ...(name === host ? { registryHealth: 'ready' } : {}) } },
    })), ledger);
    const old = { RESOURCE_FACTS_LEDGER: process.env.RESOURCE_FACTS_LEDGER, RESOURCE_FACTS_POLICY: process.env.RESOURCE_FACTS_POLICY };
    try {
      process.env.RESOURCE_FACTS_LEDGER = ledger;
      process.env.RESOURCE_FACTS_POLICY = join(root, 'no-policy.json');
      const done = loadOnboardDone();
      const policy = loadWorldRowsPolicy();
      const read = () => worldRows({ ...base, hosts: liveHostViews(root, null, base.nowMs) }, policy);
      const before = read();
      const unmeasured = resourceFacts().hosts.find(h => h.host === cold);
      if (!unmeasured) return simWorldFailure('Missing ledger fixture');
      const admitted = ROUTE_PURPOSES.filter(p => eligibility(unmeasured, p).ok);
      const calls: string[] = [];
      const vars = withOnboardCheck('spot-onboard', { target: host }, done);
      if (!vars) return simWorldFailure('Missing relay tool definition');
      const result = runDoor(policy.doors['spot-onboard']!, vars, policy.forbidArgv, argv => {
        calls.push(argv.join(' '));
        const ok = argv.length === 3 && argv[0] === 'ssh' && argv[1] === host &&
          (argv[2] === 'bash -lc "eln hq heartbeat --json >/dev/null 2>&1; eln hq seen"' || argv[2] === 'bash -lc "command -v bun"');
        return { status: ok ? 0 : 127, out: ok ? 'seen' : 'unavailable' };
      });
      liveWriteRows([{ host, row: { at, verdict: 'ready', failed: [],
        passed: ['base', 'gate_runtime', 'root_disk', 'data_disk', 'tailnet_name', 'unheld', 'gate_role', 'gate_mirror', 'pty_spawn', 'impl_role', 'worker_identity', 'work_tree', 'git_identity', 'eln_version', 'gh', 'codex'] } }], ledger);
      resetResourceFactsCache();
      const after = read();
      const doctor = HOST_DOCTOR_CHECKS.find(c => c.id === 'path.noninteractive')!;
      const checks: Record<string, boolean> = {
        missingHealth: unmeasured.registryHealth === 'unmeasured' && before.rows.some(r => r.id === cold && r.facts.health === 'unmeasured'),
        outsideLanes: admitted.length === 0 && !before.choices.some(c => c.target === cold),
        incomplete: before.rows.some(r => r.id === host && r.status === 'onboard-incomplete'),
        door: result.ok && calls.length === 2 && vars.onboard_check === 'command -v bun',
        healed: after.rows.some(r => r.id === host && r.status === 'ok' && r.facts.onboard === 'ok') && !after.choices.some(c => c.target === host),
      };
      for (const target of [host, 'vm-relay']) {
        const kind = liveOnboardKind(target, done);
        const onboard = { kind: kind.kind, tools: onboardSpec(kind.kind, done).tools };
        const path = doctor.expect({ status: 1, stdout: '/bin/bun\n', stderr: '' }, { platform: 'linux', arch: 'arm64', expected: {}, onboard });
        const spawn = preflight({
          host: target, seat: 'HAND-T1', accounts: ['acct-b'], hostDeclared: true, taken: new Set<string>(), hands: [],
          plan: { word: 'terra', runtime: 'codex', modelId: 'm', prefix: 'HAND-T', pad: 1 },
          facts: { platform: 'linux', home: root, cores: 8, memMb: 32768, eln: true, shellKeyEnv: [] },
          ...(kind.kind === 'relay' ? { relayHost: { why: kind.why } } : {}),
        }, loadHandSpawnPolicy());
        checks[target + '.doctor'] = path.status === 'pass';
        checks[target + '.spawn'] = !spawn.ok && spawn.refusals.some(r => r.includes('hq:<backend>')) &&
          !spawn.refusals.some(r => /CODEX-VERSION-PIN|gh auth|login mirror/i.test(r));
      }
      const failed = Object.keys(checks).filter(k => !checks[k]);
      ctx.recorder.event('S2', { checks, calls, admitted, health: unmeasured.registryHealth });
      ctx.recorder.event('simkit.metric', { failed: failed.length, admitted: admitted.length });
      return failed.length ? simWorldFailure('S2 failed: ' + failed.join(', ')) : { ok: true };
    } finally {
      for (const [key, value] of Object.entries(old)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  },
}];
