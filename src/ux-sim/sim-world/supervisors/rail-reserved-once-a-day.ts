import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { createRailInstallDevice } from '../../../kit/stage-ledger/rail-world-install.js';
import type { ResourceFacts } from '../../../kit/resource-facts/types.js';
import { pickHost } from '../../../kit/resource-facts/route.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const scenario: SimWorldScenario = {
  id: 'RAIL-RESERVED-ONCE-A-DAY',
  title: 'Reserved hosts receive verified builds once daily without interrupting users',
  async run(ctx) {
    const sha = 'b'.repeat(40), calls: string[] = [], rows: string[] = [];
    const waiters: Array<() => void> = [];
    const waitForRows = (count: number) => new Promise<void>(resolve => {
      const check = () => { if (rows.filter(row => row.startsWith('reserved ')).length >= count) resolve(); };
      waiters.push(check);
      check();
    });
    const facts = { hosts: [
      { host: 'hq', hq: true, health: 'healthy', source: 'ledger', paid: false },
      { host: 'worker', hq: false, health: 'healthy', source: 'ledger', paid: false },
      { host: 'reserved', hq: false, health: 'reserved', source: 'ledger', paid: false },
      { host: 'offline', hq: false, health: 'reserved', source: 'ledger', paid: false },
    ] } as unknown as ResourceFacts;
    let now = new Date('2026-12-24T00:00:00.000Z');
    let serviceConnected = true, reservedUpdates = 0, blockOffline = false;
    let signalOffline!: () => void, releaseOffline!: () => void;
    const offlineEntered = new Promise<void>(resolve => { signalOffline = resolve; });
    const offlineRelease = new Promise<void>(resolve => { releaseOffline = resolve; });
    const device = createRailInstallDevice('hq', undefined, {
      origin: async () => 'https://example.invalid/repo.git',
      run: async (host, argv) => {
        if (host === 'offline') {
          if (blockOffline) { signalOffline(); await offlineRelease; }
          throw new Error('host did not answer');
        }
        if (host === 'reserved' && argv.includes('self-update')) {
          reservedUpdates++;
          if (argv.includes('--restart')) serviceConnected = false;
        }
        if (argv.includes('--git-dir')) return '.git';
        if (argv.includes('status')) return '';
        if (argv.includes('HEAD') || argv.includes('--version')) return sha;
        if (argv.includes('verify-screen') || argv[0] === 'cat') return JSON.stringify({ commit: sha });
        return '';
      },
    });
    const run = () => railLedgerRun([], {
      stateRoot: ctx.universeRoot, host: 'hq', env: { ELANOUS_ACTOR: 'graph:rail' }, now: () => now,
      out: line => { rows.push(line); waiters.forEach(check => check()); }, err: line => rows.push(line), railAllowed: () => true, readWorldFacts: () => facts,
      installHost: async call => {
        calls.push(call.host);
        if (call.host === 'reserved' || call.host === 'offline') return device(call);
        return { ok: true, installedSha: call.sha, screenSha: call.sha };
      },
      spawn: () => { throw new Error('unexpected shell wrapper'); },
    }, { worldHosts: true, railDir: join(ctx.universeRoot, 'rail'), pin: sha });
    const first = await run();
    await waitForRows(2);
    const firstCalls = [...calls], firstRows = [...rows];
    now = new Date('2026-12-24T23:59:59.999Z');
    const second = await run();
    const beforeExpiry = calls.filter(host => host === 'reserved').length;
    now = new Date('2026-12-25T00:00:00.000Z');
    const third = await run();
    await waitForRows(4);
    const afterExpiry = calls.filter(host => host === 'reserved').length;
    // Leave the outside device unanswered while a second real rail runs.
    now = new Date('2026-12-26T00:00:00.000Z');
    blockOffline = true;
    const rowsBeforeHang = rows.length;
    const pending = run();
    await offlineEntered;
    const pendingBeforeRelease = await Promise.race([pending, Bun.sleep(1000).then(() => 'still pending')]);
    const workersBefore = calls.filter(host => host === 'worker').length;
    let concurrent = -1;
    try { concurrent = await run(); } finally { releaseOffline(); }
    const pendingRc = await pending;
    await waitForRows(6);
    const hangRows = rows.slice(rowsBeforeHang).filter(row => row.startsWith('reserved offline:'));
    const hangDidNotDelayRail = concurrent === 0 && pendingRc === 0 && pendingBeforeRelease === 0
      && calls.filter(host => host === 'worker').length === workersBefore + 1
      && hangRows.length === 1 && hangRows[0]!.includes('host did not answer');
    const routingFacts = { ...facts, hosts: facts.hosts.map((host, priority) => ({ ...host, roles: ['test' as const], priority, ncpu: 8, diskFreeMb: 100_000, load1: 0 })) };
    const choice = pickHost('test-run', {
      facts: routingFacts,
      probe: host => ({ host, reachable: true, load1: 0, ncpu: 8, diskFreeMb: 100_000 }),
      spreadPolicy: { jobCpuWeight: 1, localHeadroomMax: 1, hardLoadMax: 1, reviewHandGatePenalty: 0, dispatchWindowSec: 120, coresPerSlot: 1, minDiskFreeMb: 0, diskFactMaxAgeMin: 0 },
      inflight: {}, capacities: {}, leaseFull: new Set(), stateRoot: ctx.universeRoot, recordDispatch: true,
      nowMs: now.getTime(),
    });
    const checks = {
      success: first === 0 && second === 0 && third === 0 && firstRows.includes(`reserved reserved: installed ${sha}`),
      ordinaryFirst: firstCalls.indexOf('hq') >= 0 && firstCalls.indexOf('worker') >= 0 && firstCalls.indexOf('reserved') > firstCalls.indexOf('hq') && firstCalls.indexOf('reserved') > firstCalls.indexOf('worker'),
      onceBeforeExpiry: beforeExpiry === 1,
      againAtExpiry: afterExpiry === 2,
      offlineOneRow: firstRows.filter(row => row.includes('offline')).length === 1,
      hangDidNotDelayRail,
      serviceConnected: serviceConnected && reservedUpdates === 3,
      noPlacement: choice.host !== 'reserved' && choice.skipped.some(item => item.host === 'reserved'),
    };
    ctx.recorder.event('rail.reserved-install', { checks, firstCalls, firstRows });
    return Object.values(checks).every(Boolean) ? { ok: true } : simWorldFailure('reserved host contract failed', JSON.stringify(checks));
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scenario,
  { ...scenario, id: 'RAIL-RESERVED-ONCE-A-DAY-REST-OPEN' },
];
