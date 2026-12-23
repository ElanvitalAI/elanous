// UNION-KEEPS-ITS-SERVERS — a union member runs on the server its slice names, and when that server is closed, the member goes to an open one.
// Fake device = the remote bodies, git and the brain. Real code = runUnionImplementation, captainCodeStart, liveUnionImplementation up to its
// first member, filterCaptainRoom, unionPlacement ⊕ the real union-live.yaml.
import { join } from 'node:path';
import { parseGoalsText } from '../../../cli/fleet-cli.js';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import { filterCaptainRoom } from '../../../kit/elan-organ/captain-readiness.js';
import type { LiveUnit } from '../../../kit/elan-organ/live.js';
import { runUnionImplementation, unionImplPolicy } from '../../../kit/elan-organ/union-impl.js';
import { liveUnionImplementation, unionHostFilter } from '../../../kit/elan-organ/union-impl-live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOSTS = ['alpha', 'beta', 'gamma', 'delta'], slots = Object.fromEntries(HOSTS.map(h => [h, 8]));
const units = (makers: readonly Partial<LiveUnit>[]): LiveUnit[] => [{ id: 'look', role: 'research', goal: 'look' }, ...makers.map((m, i) => ({ id: `make-${i}`, role: 'make', goal: `make-${i}`, ...m })),
  { id: 'check', role: 'verify', goal: 'check' }, { id: 'read', role: 'review', goal: 'read' }];

/** Run the union and say on which server each unit's body started, in order. */
async function run(root: string, work: readonly LiveUnit[], lost?: string) {
  const base = 'a'.repeat(40), delivered = new Map<string, string>(), ran: Record<string, string[]> = {}; let head = base, serial = 0;
  const git = (args: readonly string[]) => {
    if (args[0] === 'rev-parse') return head;
    if (args[0] === 'ls-remote') return `${delivered.get(args.at(-1)!)}\t${args.at(-1)}`;
    if (args[0] === 'rev-list') return '1';
    if (args[0] === 'diff') return 'change.ts\0';
    if (args[0] === 'merge') head = args.at(-1)!;
    return '';
  };
  const start = captainCodeStart(async () => { throw Error('unexpected local body'); }, { code: () => true, source: () => ({ branch: 'OP/union-sim', base }), localHost: 'captain', git, sleep: async () => {},
    room: () => ({ slots, skipped: [] }), remote: { leaseMs: 1, ready: async () => true, async run(host, raw) {
      const unit = parseGoalsText(JSON.stringify([raw]))[0]!, id = raw.goal.split('\n')[0]!;
      (ran[id] ??= []).push(host);
      if (host === lost) return { state: 'lost', detail: 'host lost' };
      const sha = (++serial).toString(16).padStart(40, '0');
      delivered.set(`refs/heads/${unit.branch}`, sha);
      const by = id === 'read' ? 'review-body' : 'make-body';
      return { state: 'finished', envelope: { id: unit.id!, goal: unit.goal, lane: '', workerId: `body-${serial}`, left: [], state: 'done', summary: 'done', pid: serial, measurement: { driver: 'child-harness', rss_mb: 1024, minutes: 60, source: 'synthetic' },
        answeredBy: [{ provider: by, model: 'sim' }], selectedBrain: { name: 'sim', model: 'sim', provider: by, billing: 'subscription' },
        code: { kind: 'CODE', branch: unit.branch!, base: unit.base!, head: sha, files: ['change.ts'], tests: { head: sha, command: 'bun test change.test.ts', exitCode: 0, receipt: 'PASS' } } } } as never;
    } } });
  const result = await runUnionImplementation(root, 'fixture-cell', 'A small change', { git, start, hosts: () => HOSTS, decompose: async () => work,
    brain: role => ({ family: role === 'review' ? 'review-body' : 'make-body', route: `sim-${role}`, model: 'sim' } as ElanBrain),
    door: { async open(_need, _brain, launch) { const handle = await launch(); return 'refused' in handle ? handle : { body: handle.elan, host: handle.host, handle }; }, release() {} },
    accept: async (pr, at) => ({ pr, head: at, url: `https://example.invalid/repo/pull/${pr}`, mergeSha: at, checks: 'synthetic', landed: true }), pr: async () => 42, autopsy: async () => 'recover' }, 'sim-run');
  return { ok: result.ok, ran, why: result.failure };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNION-KEEPS-ITS-SERVERS',
  title: 'A union member runs on the server its slice names, and on an open one when that server is closed',
  async run({ universeRoot: root }) {
    const policy = unionImplPolicy(), named = ['beta', 'gamma', 'delta'];
    const asks = units(named.map(host => ({ host }))), avoids = units(named.map(h => ({ avoidHosts: HOSTS.filter(x => x !== h) })));
    const paper = async (work: readonly LiveUnit[], open: Readonly<Record<string, number>>, skipped: string[] = []) =>
      await liveUnionImplementation(join(root, 'paper'), 'fixture-cell', 'A small change', root, { units: work, dryRun: true }, () => ({ policy, hosts: Object.keys(open), slots: open, skipped })) as unknown as { ok: boolean; moved?: string; placement: { unit: string; role: string; host: string | null }[] };
    const table = (r: { placement: { unit: string; host: string | null }[] }) => Object.fromEntries(r.placement.map(p => [p.unit, p.host]));
    const byName = await run(join(root, 'name'), asks), byAvoid = await run(join(root, 'avoid'), avoids), moved = await run(join(root, 'lost'), asks, 'beta');
    const makers = (r: { ran: Record<string, string[]> }) => named.map((_h, i) => r.ran[`make-${i}`]);
    const first = (r: { ran: Record<string, string[]> }) => Object.fromEntries(Object.entries(r.ran).map(([id, on]) => [id, on[0]]));
    const before = await paper(asks, slots);
    // the third server is closed, and then the only server that could check their work is asked for too
    const { gamma: _g, ...three } = slots, why = 'gamma: reserved for pre-land checks';
    const closed = await paper(asks, three, [why]), noCheck = await paper(units(HOSTS.map(host => ({ host }))), slots);
    // a server that takes hands is open to members, also when it runs checks beside them
    const fact = (host: string, tags: string[]): HostFact => ({ host, preemptible: true, tags: ['billing:spot', ...tags], roles: [], paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 1, ncpu: null, note: null, source: 'ledger' });
    const facts = { hosts: [fact('alpha', ['role:hand', 'role:test', 'role:gate']), fact('beta', ['role:test', 'role:gate'])] };
    const open = Object.keys(filterCaptainRoom({ slots: { alpha: 1, beta: 1 }, skipped: [] }, facts, unionHostFilter({})).slots);
    const got = { name: [byName.ok, makers(byName)], avoid: [byAvoid.ok, makers(byAvoid)], same: JSON.stringify(Object.entries(table(before)).sort()) === JSON.stringify(Object.entries(first(byName)).sort()),
      moved: [moved.ran['make-0']!.length, moved.ran['make-0']![0], moved.ran['make-0']![1] !== 'beta'], closed: [closed.ok, closed.moved, table(closed)['make-1']! in three], noCheck: [noCheck.ok, /a make member may not run there/.test(noCheck.moved ?? ''), new Set(noCheck.placement.filter(p => p.role === 'make').map(p => p.host)).has(table(noCheck).check!)], open };
    const no = 'make-1 asks for gamma: reserved for pre-land checks';
    const want = { name: [true, named.map(h => [h])], avoid: [true, named.map(h => [h])], same: true, moved: [2, 'beta', true], closed: [true, no, true], noCheck: [true, true, false], open: ['alpha'] };
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : simWorldFailure('a member did not run where its slice asked, or a closed server stopped the union', JSON.stringify({ got, want, table: table(before), ran: [byName, byAvoid, moved] }));
  },
}];
