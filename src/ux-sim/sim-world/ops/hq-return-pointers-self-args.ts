import { Command } from 'commander';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { registerHqReturnCommand, readHqLease } from '../../../hq/hq.js';
import { fileLeaseStore } from '../../../hq/lease.js';
import { arbiterTransferEvents } from '../../../hq/transfer-events.js';
import type { HqReturnReceipt } from '../../../hq/return-pointers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-RETURN-POINTERS-SELF-ARGS',
  title: 'Return HQ pointers after partial promotion using only lease and declarations',
  async run(ctx) {
    const root = ctx.universeRoot;
    const remote = join(root, 'mounted', 'config.json');
    const local = join(root, 'config.json');
    const federation = join(root, 'federation.yaml');
    const registry = join(root, 'els', 'hosts.json');
    const ledger = join(root, 'lease.json');
    const history = join(root, 'events.jsonl');
    const read = (path: string) => readFileSync(path, 'utf8');
    mkdirSync(join(root, 'mounted'), { recursive: true });
    mkdirSync(join(root, 'els'), { recursive: true });
    writeFileSync(federation, stringify({
      version: 1, hosts: { office: { ssh: 'office' }, spare: { ssh: 'spare' }, worker: { ssh: 'worker' } },
      hq: { authorityLocation: 'office' },
      spaces: { HND: { coordinator: 'HAND', seats: ['HAND'] } },
      seats: { HAND: { remote: { allowed: true }, host: 'worker', cwd: root, runtime: 'shell', title: 'Hand' } },
    }));
    writeFileSync(local, JSON.stringify({ llm: { codexTokenOwnerHost: 'spare' }, hq: { tailnetDomain: 'test.ts.net', remoteConfig: remote } }));
    writeFileSync(registry, '{"hosts":[{"name":"spare","baseUrl":"http://spare.test.ts.net:8790"}]}');
    writeFileSync(remote, '{"taskAgent":{"parentHost":[{"host":"spare"}]}}');
    writeFileSync(history, '{"generation":8,"direction":"promote","from":"office","to":"spare"}\n');
    const store = fileLeaseStore(ledger, () => 110);
    const events = arbiterTransferEvents('fixture', () => ({ status: 0, stdout: read(history), stderr: '' }));
    const invoke = async (args: string[] = []) => {
      const command = new Command('hq');
      const receipts: HqReturnReceipt[] = [];
      registerHqReturnCommand(command, {
        configDir: root, stateRoot: root, recent: events.recent,
        readLease: () => readHqLease({ store, config: { hostName: 'office' }, hostPath: join(root, 'host') }),
        leaseHeld: () => JSON.parse(read(ledger)).holder === 'office',
        hands: { home: 'HND', isHand: seat => seat === 'HAND' },
        list: async () => ({ exitCode: 0, message: '{"panes":[{"address":"worker:w1/t1/p1","reach":"up","seat":"HAND"}]}' }),
      }, receipt => receipts.push(receipt));
      await command.parseAsync(['return-pointers', '--apply', ...args], { from: 'user' });
      ctx.recorder.event('hq.return', { args, receipt: receipts[0] });
      return receipts[0]!;
    };
    const pointers = () => [local, federation, registry, remote].map(read).join('\n');
    const before = pointers();
    ctx.recorder.step('Live promoted owner and missing handback history both prevent writes');
    writeFileSync(ledger, '{"holder":"spare","generation":8,"renewedAt":100,"ttlSeconds":60}');
    if ((await invoke()).ok || pointers() !== before) return simWorldFailure('Live owner displaced', 'Promotion was still active');
    writeFileSync(ledger, '{"holder":"office","generation":9,"renewedAt":105,"ttlSeconds":60}');
    if ((await invoke()).ok || pointers() !== before) return simWorldFailure('Guessed previous HQ', 'Missing generation 9');
    ctx.recorder.step('Apply the recorded handback with no supplied targets');
    writeFileSync(history, '{"generation":9,"direction":"handback","from":"spare","to":"office"}\n', { flag: 'a' });
    const result = await invoke();
    if (!result.ok || !['hq.authorityLocation="office"', 'llm.codexTokenOwnerHost="office"', 'els/hosts.json="worker"',
      'taskAgent.parentHost[0]="office"', 'HND="worker:w1/t1/p1"'].every(line => result.lines.includes(line))
      || parse(read(federation)).hq.authorityLocation !== 'office' || JSON.parse(read(local)).llm.codexTokenOwnerHost !== 'office'
      || JSON.stringify(JSON.parse(read(registry)).hosts.map((h: { name: string }) => h.name)) !== '["worker"]'
      || JSON.parse(read(remote)).taskAgent.parentHost[0].host !== 'office') {
      return simWorldFailure('Incomplete handback', result.lines.join('\n'));
    }
    const after = pointers();
    writeFileSync(history, '');
    const explicit = await invoke(['--previous', 'spare', '--peer', 'worker', '--hand-space', 'HND', '--remote-config', remote]);
    if (!explicit.ok || pointers() !== after) return simWorldFailure('Explicit inputs lost', explicit.lines.join('\n'));
    return { ok: true };
  },
}];
