import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { railLedgerRun, type RailLedgerCliDeps } from '../../../cli/rail-ledger-cli.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { readDesiredRecord } from '../../../kit/stage-ledger/rail-desired.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-HOSTS-FROM-WORLD-FACTS-1',
  title: 'The rail installs a newly registered spot worker and rejects unsafe hostnames',
  async run(ctx) {
    const policyFile = join(ctx.universeRoot, 'resource-facts.json');
    const railDir = join(ctx.universeRoot, 'rail');
    const host = `spot-aws-${Math.floor(ctx.random() * 0x100000000).toString(16)}`;
    const existingHost = 'sim-existing-worker';
    const sha = 'd'.repeat(40);
    const installed = new Map<string, string>();
    const errors: string[] = [];
    const at = new Date('2026-12-07T00:00:00Z');
    let registration = 0;
    const ledgerPath = () => join(ctx.universeRoot, `world-${registration}.jsonl`);
    writeFileSync(policyFile, '{}');
    writeFileSync(ledgerPath(), '');
    const deps: RailLedgerCliDeps = {
      stateRoot: ctx.universeRoot,
      host: 'sim-rail-controller',
      env: { ELANOUS_ACTOR: 'graph:rail' },
      out: () => {},
      err: line => errors.push(line),
      railAllowed: () => true,
      readWorldFacts: () => resourceFacts({ policyFile, ledgerPath: ledgerPath(), now: at }),
      async installHost(call) {
        installed.set(call.host, call.sha);
        ctx.recorder.event('rail.device-installed', { host: call.host, sha: call.sha });
        return { ok: true, installedSha: installed.get(call.host)! };
      },
      spawn() { throw new Error('The world-facts rail invoked a shell wrapper'); },
    };
    const register = (names: readonly string[]) => {
      registration++;
      recordWorldEvents(names.map(name => ({
        event: 'world-actor', at: at.toISOString(), by: 'sim-guardian',
        actor: { id: `vm:${name}`, host: name, kind: 'vm', mode: 'owner', registered: true,
          meta: { roles: ['gate', 'test'], health: 'healthy', paid: true, paidApproved: true } },
      })), ledgerPath());
      ctx.recorder.event('rail.world-hosts-registered', { names });
    };
    const beforeRegistration = await railLedgerRun([], deps, { worldHosts: true, railDir, pin: sha });
    register([existingHost]);
    const firstRc = await railLedgerRun([], deps, { worldHosts: true, railDir, pin: sha });
    const firstHosts = [...installed.keys()];
    installed.clear();
    register([existingHost, host]);
    const rc = await railLedgerRun([], deps, { worldHosts: true, railDir, pin: sha, rollbackOnFail: true });
    const pin = readDesiredRecord(join(railDir, 'DESIRED.json'));
    const rejected: number[] = [];
    const unsafe = ['-bad', 'bad host', 'bad/host', 'bad\\host', 'bad..host', 'bad\n'];
    for (const name of unsafe) {
      register([host, name]);
      rejected.push(await railLedgerRun([], deps, { worldHosts: true, railDir, pin: 'e'.repeat(40) }));
    }
    register([host]);
    const readErrors: string[] = [];
    const readFailure = await railLedgerRun([], {
      ...deps, err: line => readErrors.push(line),
      readWorldFacts: () => { throw new Error('injected world facts read failure'); },
    }, { worldHosts: true, railDir, pin: sha });
    ctx.recorder.event('rail.world-facts-read-failure', { rc: readFailure, errors: readErrors });
    const writeErrors: string[] = [];
    const writeFailure = await railLedgerRun([], {
      ...deps, err: line => writeErrors.push(line),
      installHost: async () => ({ ok: false, installedSha: null, detail: 'injected device write failure' }),
    }, { worldHosts: true, railDir, pin: sha });
    ctx.recorder.event('rail.device-write-failure', { rc: writeFailure, errors: writeErrors });
    const ok = readFailure !== 0 && readErrors.some(line => line.includes('injected world facts read failure'))
      && writeFailure !== 0 && writeErrors.some(line => line.includes('injected device write failure'))
      && beforeRegistration !== 0 && firstRc === 0 && firstHosts.length === 1 && firstHosts[0] === existingHost
      && rc === 0 && pin?.sha === sha && installed.size === 2 && installed.get(existingHost) === sha && installed.get(host) === sha
      && rejected.every(code => code !== 0) && errors.filter(line => line.includes('invalid host')).length === unsafe.length
      && readDesiredRecord(join(railDir, 'DESIRED.json'))?.sha === sha;
    ctx.recorder.event('rail.world-hosts-checked', { beforeRegistration, rc, rejected, errors });
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ beforeRegistration, firstRc, firstHosts, rc, pin, installed: [...installed], rejected, errors, readFailure, readErrors, writeFailure, writeErrors }) };
  },
}];
