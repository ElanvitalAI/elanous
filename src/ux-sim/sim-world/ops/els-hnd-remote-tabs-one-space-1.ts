import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parsePaneRows, parseRemoteRows } from '../../../els/attach-view.js';
import { createFederation } from '../../../els/federation.js';
import { buildTabRow, logicalSpaceRows } from '../../../els/space-tabs-view.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELS-HND-REMOTE-TABS-ONE-SPACE-1',
    title: 'Local and host-merged remote hands share one HND tab row',
    async run(ctx) {
      const local = JSON.stringify({ panes: [
        { address: 'w0/t0/p0', pane: 'p0', workspace: 'OP', seat: 'OP' },
        { address: 'w1/t1/p1', pane: 'p1', workspace: 'HND', seat: 'HAND-01' },
      ] });
      const listing = (host: string) => join(ctx.universeRoot, host + '.json');
      const fed = createFederation({
        localHost: 'hq',
        askLocal: async () => ({ exitCode: 0, message: local }),
        registry: { rejected: [], hosts: ['mbp', 'minih'].map(name => ({ name, baseUrl: 'http://' + name + '.invalid' })) },
        fetchJson: async host => ({ status: 200, body: JSON.parse(readFileSync(listing(host.name), 'utf8')) }),
      });
      const hand = (tab: string, pane: string, seat: string) => ({ ws: 'w2', workspace: 'HND', tab, pane, seat, title: seat });
      const expected = ['p1', 'mbp:w2/t1/p2', 'mbp:w2/t2/p4', 'minih:w2/t1/p3', 'minih:w2/t2/p5'];
      for (const omit of [false, true]) {
        // Keep both hosts online and their first hands visible even in the omission case.
        const mbp = [hand('t1', 'p2', 'HAND-41')];
        const secondHostPanes = [hand('t1', 'p3', 'HAND-42')];
        if (!omit) {
          mbp.push(hand('t2', 'p4', 'HAND-43'));
          secondHostPanes.push(hand('t2', 'p5', 'HAND-44'));
        }
        writeFileSync(listing('mbp'), JSON.stringify({ host: 'mbp', panes: mbp }));
        writeFileSync(listing('minih'), JSON.stringify({ host: 'minih', panes: secondHostPanes }));
        const rows = [...parsePaneRows(local), ...parseRemoteRows((await fed.list()).message)];
        const spaces = logicalSpaceRows(rows).map(row => [row.seat, row.workspace, row.wsId]);
        const tabs = buildTabRow(rows, 'mbp:w2/t1/p2', 240).tabs.map(tab => tab.pane);
        const complete = isDeepStrictEqual(tabs, expected);
        ctx.recorder.event('els:hnd-tabs', { omit, spaces, tabs, complete });
        if (complete === omit) return simWorldFailure(JSON.stringify({ omit, tabs }), 'Unexpected HND membership');
        if (omit && !isDeepStrictEqual(tabs, ['p1', 'mbp:w2/t1/p2', 'minih:w2/t1/p3'])) {
          return simWorldFailure(JSON.stringify(tabs), 'Omission must preserve the three original hands');
        }
        if (!omit && !isDeepStrictEqual(spaces, [
          ['OP', 'OP', 'w0'], ['HAND-01', 'HND', 'w1'], ['HAND-41', 'HND', 'w1'],
          ['HAND-43', 'HND', 'w1'], ['HAND-42', 'HND', 'w1'], ['HAND-44', 'HND', 'w1'],
        ])) return simWorldFailure(JSON.stringify(spaces), 'Hands must share HND and leave OP separate');
      }
      return { ok: true };
    },
  },
];
