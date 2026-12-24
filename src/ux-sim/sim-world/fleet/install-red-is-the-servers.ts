// INSTALL-RED-IS-THE-SERVERS — 12-24: 22 of 30 repairs that ended without a change were asked for because three arm64 spots could not install the
// dependencies of a pull request that changes none. Real: the conductor's pregate node, its ledger and what it reads of a sealed red. Synthetic: servers.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePregate, readLedger, type ConductorDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import { redText } from '../../../kit/fleet-conductor/pregate-red.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INSTALL-RED-IS-THE-SERVERS',
  title: 'An install that fails on one server is measured on another; on two servers, or with a changed dependency, it is the pull request\'s',
  async run(ctx) {
    const dir = join(ctx.universeRoot, `install-red-${ctx.seed}`), head = 'af20123456789abcdef0123456789abcdef01234a', at = (m: number) => new Date(Date.UTC(2026, 11, 24, 11, m)); mkdirSync(dir, { recursive: true });
    const starts: string[] = [], cells: string[] = [], hash = (v: string) => createHash('sha256').update(v).digest('hex');
    /** 91: server a cannot install, b can. 92: neither can. 93: the pull request changes the lock. */
    const receipt = (pr: number, host: string) => JSON.stringify(pr === 91 && host === 'gate-b' ? { pr, head, status: 'LIGHT_PASS_NOT_FULL_GATE' }
      : { pr, head, host, status: 'RED', failure: pr === 93 ? 'frozen-install_RED' : 'install_RED', steps: [{ name: 'checkout', exit: 0 }, { name: pr === 93 ? 'frozen-install' : 'install', exit: 1 }] });
    const row = (pr: number) => readLedger(d).pregates[String(pr)]!;
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: Object.fromEntries([91, 92, 93].map(pr => [pr, { pr, head, state: 'running', cell: null, world: null, version: '0.4.14', host: 'gate-a', tried: ['gate-a'], requeues: 0, at: at(0).toISOString(), startedAt: at(0).toISOString() }])) }));
    const d: ConductorDeps = { dir, now: at(1), runId: 'sim-install-red', policy: loadFleetConductorPolicy(), ports: {
      hosts: () => ['gate-a', 'gate-b'], pregateStart: (pr, host) => { starts.push(`${pr} ${host}`); return { ok: true, detail: 'started' }; },
      pregatePoll: pr => { const r = receipt(pr, row(pr).host!), red = r.includes('"RED"'); return { rc: red ? 1 : 0, lastLine: JSON.stringify({ status: red ? 'RED' : 'LIGHT_PASS_NOT_FULL_GATE', head, receipt: `/w/${pr}/receipt.json`, receiptSha256: hash(r) }) }; },
      pregateRedEvidence: (pr, host) => ({ receipt: receipt(pr, host), focused: '' }),
      prView: () => ({ state: 'OPEN', isDraft: true, head }), addPregateRepair: (_v, cell) => { cells.push(cell.id); },
      boards: () => ['0.4.14'], boardList: () => [], boardSet: () => false, throughput: () => ({ lands: 0, target: 0 }), brain: async () => null, accountPin: () => ({ account: null, why: 'sim' }),
      launch: () => ({ ok: false, detail: 'unused' }), readBatch: () => null, prReady: () => false, mail: () => false } };
    const got: unknown[] = [];
    for (const minute of [1, 2, 3]) { nodePregate({ ...d, now: at(minute) }); got.push([[91, 92, 93].map(pr => `${row(pr).state} ${row(pr).host} ${row(pr).requeues}`), [...cells].sort(), [...starts].sort()]); }
    // The one that gets the repair reads how the install ended.
    got.push(redText(receipt(92, 'gate-b'), step => (step === 'install' ? 'gyp ERR! Connect Timeout Error\n' : null)).includes('gyp ERR! Connect Timeout Error'));
    // One gate at a time on a server: 92 waits a round for gate-b.
    const again = ['91 gate-b', '92 gate-b'];
    const want = [[['running gate-b 1', 'queued gate-a 1', 'red gate-a 0'], ['LAND-REPAIR-93'], ['91 gate-b']], [['pass gate-b 1', 'running gate-b 1', 'red gate-a 0'], ['LAND-REPAIR-93'], again],
      [['pass gate-b 1', 'red gate-b 1', 'red gate-a 0'], ['LAND-REPAIR-92', 'LAND-REPAIR-93'], again], true];
    ctx.recorder.event('fleet.install-red', { starts: starts.length });
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'The red of an install went elsewhere', diff: `expected ${JSON.stringify(want)} got ${JSON.stringify(got)}` };
  },
}];
