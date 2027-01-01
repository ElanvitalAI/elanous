// Exercise the real host check and duplicate repair against a fake els list and close port.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-NEVER-CLOSES-A-PERSONS-TAB',
  title: "Host check never requests closure of a person's or Claude session's tab",
  async run(ctx) {
    const root = join(ctx.universeRoot, 'host-check'), bin = join(root, 'bin');
    mkdirSync(bin, { recursive: true });
    const row = (pane: string, extra: object) => ({ host: 'hq', reach: 'local', state: 'working', cwd: '/seats/OP', address: 'hq:w/t/' + pane, ...extra });
    const listing = { panes: [
      row('body', { kind: 'eln', command: ['eln'], viewerCount: 0 }),
      row('twin', { kind: 'eln', command: ['eln'], viewerCount: 0 }),
      row('claude-op', { kind: 'claude', command: ['claude'], viewerCount: 0 }),
      row('watched', { kind: 'eln', command: ['eln'], viewerCount: 1 }),
      row('typed', { kind: 'eln', command: ['eln'], viewerCount: 0, personKeyAt: 1 }),
      row('organ', { kind: 'eln', command: ['eln', 'loop', 'view', 'op-organ'], viewerCount: 0 }),
      row('unknown', {}),
    ] };
    writeFileSync(join(bin, 'els'), `#!/bin/sh\n[ "$1" = ls ] && [ "$2" = --json ] && printf '%s\\n' '${JSON.stringify(listing)}'\n`, { mode: 0o755 });
    const seats = join(root, 'seats.json');
    writeFileSync(seats, JSON.stringify({ version: 1, seats: [{ address: 'OP', host: 'local', target: 'els:w/t/body', wake: 'els', replyBody: 'agent', optIn: true }] }));
    const calls: string[] = [], details: string[] = [], previousPath = process.env.PATH;
    process.env.PATH = bin + ':' + previousPath;
    try {
      for (let hour = 0; hour < 24; hour++) {
        const result = await sanityTick({ root, ledger: resourceLedgerPath(root), now: new Date(Date.parse('2026-12-25T00:00:00Z') + hour * 3_600_000), apply: true, scheduled: true,
          io: { stateRoot: root, policy: loadIncidentPolicy().policy! },
          federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }),
          repair: { seats, census: async () => { throw Error('not used'); }, close: async (_host, guard) => { calls.push(guard.target); return true; } },
        });
        if ('skipped' in result || result.unknown.some(x => x.startsWith('panes')) || result.errors.length) return simWorldFailure('host check did not complete', JSON.stringify(result));
        details.push(...result.findings.filter(f => f.kind === 'seat-ambiguous').map(f => f.detail));
      }
    } finally { process.env.PATH = previousPath; }
    ctx.recorder.event('host-check-day', { details, calls });
    if (details.length !== 24 || details.some(d => d !== 'hq/OP hq:w/t/body hq:w/t/twin')) return simWorldFailure('protected or unknown tab counted as a body', JSON.stringify(details));
    if (calls.length !== 24 || calls.some(target => target !== 'twin')) return simWorldFailure('unexpected close request', JSON.stringify(calls));
    // The close port is the simulated els control-audit boundary; no real installation was observed.
    return { ok: true };
  },
}];
