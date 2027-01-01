import { join } from 'node:path';
import { setTestStateRoot } from '../../../nexus/paths.js';
import { writeHostLedgerAtomic } from '../../../nexus/host-registry/store.js';
import { projectRail, readRailRows } from '../../../kit/stage-ledger/rail.js';
import { getUserConfig, runWithUserConfigSnapshot } from '../../../user-config/reader.js';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-INSTALL-FINDS-THE-HQ-BY-ITS-REGISTERED-NAME',
  title: 'A missing install target names registered hosts',
  async run(ctx) {
    const facts = resolveFacts({ policy: null, actors: ['registered-hq', 'worker'].map(host => ({
      id: `host:${host}`, kind: 'host', host, declaredState: 'on', state: 'on', reason: null,
      meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' },
    })) });
    const errors: string[] = [];
    const rc = await railLedgerRun([], { stateRoot: ctx.universeRoot, host: 'registered-hq', railAllowed: () => true,
      readWorldFacts: () => facts, out: () => {}, err: line => errors.push(line),
      env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'sim' },
      installHost: async () => { throw new Error('unknown host must not be installed'); },
    }, { worldHosts: true, hosts: 'missing-host', pin: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', railDir: join(ctx.universeRoot, 'rail') });
    const message = errors.join('\n');
    ctx.recorder.event('unknown-host', { rc, message });
    if (rc !== 2 || !message.includes('missing-host') || !message.includes('registered-hq') || !message.includes('worker'))
      return simWorldFailure(`unknown host refusal must name registered hosts: rc=${rc} ${message}`);
    const installRoot = join(ctx.universeRoot, 'local-install');
    const calls: string[] = [];
    const installErrors: string[] = [];
    setTestStateRoot(installRoot);
    try {
      writeHostLedgerAtomic({ version: 1, hosts: { 'registered-hq': { host: 'registered-hq', aliases: ['hq-identity'], installedSha: '', lastHeartbeatMs: 1, channel: 'unknown', state: 'unknown' } } });
      const config = { ...getUserConfig(), hq: { ...getUserConfig().hq, hostName: 'hq-identity' } };
      // Keep the explicit-host cases; the additional cases exercise identity resolution.
      const localRc = await runWithUserConfigSnapshot(config, () => railLedgerRun([], { stateRoot: installRoot, host: 'registered-hq', railAllowed: () => true, readWorldFacts: () => facts,
        out: () => {}, err: line => installErrors.push(line), env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'release sim' },
        installedCommit: () => null, restartHQ: async () => {},
        installHost: async call => { calls.push(call.host); return { ok: true, installedSha: call.sha }; },
      }, { worldHosts: true, hosts: 'local', pin: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', railDir: join(installRoot, 'rail') }));
      const row = projectRail(readRailRows(installRoot)).lastByKind.rail;
      ctx.recorder.event('local-install', { rc: localRc, calls, outcome: row?.outcome, errors: installErrors });
      if (localRc !== 0 || calls.join(',') !== 'registered-hq' || row?.outcome !== 'ok')
        return simWorldFailure(`local install: rc=${localRc} calls=${calls.join(',')} outcome=${row?.outcome} errors=${installErrors.join('; ')}`);
      // Exercise the real identity-to-ledger lookup separately, without supplying deps.host.
      const resolvedRoot = join(ctx.universeRoot, 'resolved-local-install');
      const resolvedCalls: string[] = [];
      const resolvedRestarts: string[] = [];
      const resolvedErrors: string[] = [];
      const resolvedRc = await runWithUserConfigSnapshot(config, () => railLedgerRun([], { stateRoot: resolvedRoot, railAllowed: () => true, readWorldFacts: () => facts,
        out: () => {}, err: line => resolvedErrors.push(line), env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'release sim' },
        installedCommit: () => null, restartHQ: async (_dir, sha) => { resolvedRestarts.push(sha); },
        installHost: async call => { resolvedCalls.push(call.host); return { ok: true, installedSha: call.sha }; },
      }, { worldHosts: true, hosts: 'local', pin: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', railDir: join(resolvedRoot, 'rail') }));
      const resolvedRow = projectRail(readRailRows(resolvedRoot)).lastByKind.rail;
      ctx.recorder.event('resolved-local-install', { rc: resolvedRc, calls: resolvedCalls, restarts: resolvedRestarts, outcome: resolvedRow?.outcome, errors: resolvedErrors });
      if (resolvedRc !== 0 || resolvedCalls.join(',') !== 'registered-hq' || resolvedRestarts.join(',') !== 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' || resolvedRow?.outcome !== 'ok')
        return simWorldFailure(`resolved local expected rc=0 calls=registered-hq restart=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa outcome=ok; observed rc=${resolvedRc} calls=${resolvedCalls.join(',')} restart=${resolvedRestarts.join(',')} outcome=${resolvedRow?.outcome} errors=${resolvedErrors.join('; ')}`);
      const allRoot = join(ctx.universeRoot, 'all-install');
      const allCalls: string[] = [];
      const restarts: string[] = [];
      const allErrors: string[] = [];
      const allRc = await runWithUserConfigSnapshot(config, () => railLedgerRun([], { stateRoot: allRoot, host: 'registered-hq', railAllowed: () => true, readWorldFacts: () => facts,
        out: () => {}, err: line => allErrors.push(line), env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'release sim' },
        installedCommit: () => null, restartHQ: async (_dir, sha) => { restarts.push(sha); },
        installHost: async call => { allCalls.push(call.host); return { ok: true, installedSha: call.sha }; },
      }, { worldHosts: true, hosts: 'all', pin: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', railDir: join(allRoot, 'rail') }));
      const allRow = projectRail(readRailRows(allRoot)).lastByKind.rail;
      ctx.recorder.event('all-install', { rc: allRc, calls: allCalls, restarts, outcome: allRow?.outcome, errors: allErrors });
      if (allRc !== 0 || allCalls.sort().join(',') !== 'registered-hq,worker' || restarts.join(',') !== 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' || allRow?.outcome !== 'ok')
        return simWorldFailure(`all install: rc=${allRc} calls=${allCalls.join(',')} restarts=${restarts.join(',')} outcome=${allRow?.outcome} errors=${allErrors.join('; ')}`);
      const resolvedAllRoot = join(ctx.universeRoot, 'resolved-all-install');
      const resolvedAllCalls: string[] = [];
      const resolvedAllRestarts: string[] = [];
      const resolvedAllErrors: string[] = [];
      const resolvedAllRc = await runWithUserConfigSnapshot(config, () => railLedgerRun([], { stateRoot: resolvedAllRoot, railAllowed: () => true, readWorldFacts: () => facts,
        out: () => {}, err: line => resolvedAllErrors.push(line), env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'release sim' },
        installedCommit: () => null, restartHQ: async (_dir, sha) => { resolvedAllRestarts.push(sha); },
        installHost: async call => { resolvedAllCalls.push(call.host); return { ok: true, installedSha: call.sha }; },
      }, { worldHosts: true, hosts: 'all', pin: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', railDir: join(resolvedAllRoot, 'rail') }));
      const resolvedAllRow = projectRail(readRailRows(resolvedAllRoot)).lastByKind.rail;
      ctx.recorder.event('resolved-all-install', { rc: resolvedAllRc, calls: resolvedAllCalls, restarts: resolvedAllRestarts, outcome: resolvedAllRow?.outcome, errors: resolvedAllErrors });
      if (resolvedAllRc !== 0 || resolvedAllCalls.sort().join(',') !== 'registered-hq,worker' || resolvedAllRestarts.join(',') !== 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' || resolvedAllRow?.outcome !== 'ok')
        return simWorldFailure(`resolved all expected rc=0 calls=registered-hq,worker restart=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa outcome=ok; observed rc=${resolvedAllRc} calls=${resolvedAllCalls.join(',')} restart=${resolvedAllRestarts.join(',')} outcome=${resolvedAllRow?.outcome} errors=${resolvedAllErrors.join('; ')}`);
    } finally { setTestStateRoot(null); }
    return { ok: true };
  },
}];
