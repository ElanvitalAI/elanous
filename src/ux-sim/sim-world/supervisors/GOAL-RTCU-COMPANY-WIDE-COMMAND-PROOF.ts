import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import type { ElsResult } from '../../../els/core.js';
import { registerFanoutCommands } from '../../../els/fanout-cli.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { createFakeFetchDevice } from '../../fake-fetch.js';
import type { SimWorldScenario } from '../types.js';

const cases = [
  { id: 'GOAL-RTCU-COMPANY-WIDE-COMMAND-PROOF', title: 'Count tabs on two authorized company devices', refusal: '' },
  { id: 'RTCU-COMPANY-ROSTER-DRIFT', title: 'A new matching device blocks the whole group', refusal: 'exceeds authorized devices' },
  { id: 'RTCU-COMPANY-DENIED-METRIC', title: 'A tab grant cannot read pane counts', refusal: 'operation not authorized' },
  { id: 'RTCU-COMPANY-TAG-BYPASS', title: 'Raw tags cannot bypass company policy', refusal: 'requires --group' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(({ id, title, refusal }) => ({
  id, title,
  async run(ctx) {
    const root = ctx.universeRoot;
    const names = Array.from({ length: 3 }, () => `sim-${randomUUID()}`);
    // SimKit's isolated Linux network namespace has no loopback link; fake only HTTP transport.
    const origins = names.map((_, i) => `http://127.0.0.1:${18001 + i}`);
    const http = createFakeFetchDevice(origins.map(origin => ({
      url: `${origin}/els/ls`, method: 'GET',
      response: () => Response.json({ panes: [{ ws: 'work', tab: 'one', title: 'private' }] }),
    })));
    try {
      const dir = join(root, 'graphs', 'policies');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'rtcu-company.yaml'), JSON.stringify({
        groups: { support: { selector: 'role:els os:linux', hosts: names.slice(0, 2), metrics: ['tabs'] } },
      }));
      mkdirSync(join(root, 'els'), { recursive: true });
      writeFileSync(join(root, 'els', 'hosts.json'), JSON.stringify({
        hosts: names.map((name, i) => ({ name, baseUrl: origins[i] })),
      }));
      for (const [i, host] of names.entries()) {
        const member = i < 2 || id === 'RTCU-COMPANY-ROSTER-DRIFT';
        const row = writeHost({ op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'synthetic group enrollment',
          addTags: ['role:els', member ? 'os:linux' : 'os:windows', 'cloud:local'] }, { ledgerPath: resourceLedgerPath(root) });
        assert.equal(row.result, 'applied', row.why);
      }
      const cli = new Command().exitOverride();
      const emitted: ElsResult[] = [];
      registerFanoutCommands(cli, {
        stateRoot: () => root, emit: result => { emitted.push(result); },
        close: async () => { throw Error('Unexpected mutation'); }, childStateEnv: () => ({}),
      });
      const target = id === 'RTCU-COMPANY-TAG-BYPASS' ? ['--tag', 'role:els'] : ['--group', 'support'];
      const sentence = id === 'RTCU-COMPANY-DENIED-METRIC' ? 'count panes' : 'count open tabs';
      await cli.parseAsync(['fanout', ...target, '--', sentence], { from: 'user' });
      assert.equal(emitted.length, 1);
      const result = emitted[0]!;
      const cards = join(root, 'els', 'device-fanout');
      const calls = http.calls();
      if (refusal) {
        assert.deepEqual(calls, []);
        assert.equal(result.exitCode, 2);
        assert(result.message.includes(refusal), result.message);
        assert(!existsSync(cards));
      } else {
        assert.equal(result.exitCode, 0, result.message);
        assert.deepEqual(calls.map(call => `${call.method} ${call.url}`).sort(),
          origins.slice(0, 2).map(origin => `GET ${origin}/els/ls`).sort());
        const card = JSON.parse(result.message);
        assert.equal(card.group, 'support');
        assert.equal(card.status, 'complete');
        assert.equal(card.metric, 'tabs');
        assert.deepEqual(card.results.map((r: { count: number }) => r.count), [1, 1]);
        assert.deepEqual(JSON.parse(readFileSync(join(cards, `${card.runId}.json`), 'utf8')), card);
        assert(!result.message.includes('private'));
      }
      ctx.recorder.event('supervisors.company-command', { requests: calls.length, exitCode: result.exitCode });
      return { ok: true };
    } finally {
      http.restore();
    }
  },
}));
