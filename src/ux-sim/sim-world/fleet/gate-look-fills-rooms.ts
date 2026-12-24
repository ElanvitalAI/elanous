// GATE-LOOK-FILLS-ROOMS — 12-24: between two conductor rounds a look of 8 s starts the gates of the fleet, and for hours no look started one. Seven reds of
// 12-04, on servers long gone, were asked again in every look and took all of its time; 48 pull requests waited, the median 63 minutes.
// Real: the conductor's pregate node, its ledger and policy. Synthetic: the clock, the servers and GitHub's list.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePregate, readLedger, type ConductorDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-LOOK-FILLS-ROOMS',
  title: 'A look starts gates although old reds cannot be read; a ready pull request goes before a draft, and a closed one leaves the line',
  async run(ctx) {
    const dir = join(ctx.universeRoot, `look-${ctx.seed}`), head = 'af20123456789abcdef0123456789abcdef01234a', at = '2026-12-24T11:48:00.000Z'; mkdirSync(dir, { recursive: true });
    const OLD = [1, 2, 3, 4, 5, 6, 7], GONE = 8, line = [31, 40, 41, 70]; // 70 landed meanwhile, 31 and 41 are drafts, 40 waits to land
    const row = (pr: number, state: string, host?: string) => [pr, { pr, head, state, cell: null, world: null, version: '0.4.26', ...(host ? { host, startedAt: at } : {}), tried: host ? [host] : [], requeues: 0, at: '2026-12-24T11:00:00.000Z' }];
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: Object.fromEntries([...OLD.map(pr => row(pr, 'red', 'gone')), row(GONE, 'red', 'gone'), row(50, 'running', 'gate-a'), ...line.map(pr => row(pr, 'queued'))]) }));
    let clock = 0, list = true, fetchedAt = Date.parse(at), from = 0, late = 0; const starts: number[] = [], views: number[] = [];
    const d: ConductorDeps = { dir, now: new Date(at), runId: 'gate-sim', policy: loadFleetConductorPolicy(), pregateBudgetMs: 8_000, pregateClock: () => clock, ports: {
      hosts: () => ['gate-a', 'gate-b'], pregateFacts: () => null, pregateStart: pr => { clock += 200; starts.push(pr); return { ok: true, detail: 'started' }; },
      pregatePoll: pr => { if (OLD.includes(pr)) clock += 1_500; return (starts.includes(pr) ? { rc: 0, lastLine: JSON.stringify({ status: 'LIGHT_PASS_NOT_FULL_GATE', head }) } : OLD.includes(pr) || pr === GONE ? { rc: 1, lastLine: JSON.stringify({ status: 'RED', head, receipt: `/w/${pr}/receipt.json`, receiptSha256: 'a'.repeat(64) }) } : pr === 50 ? { rc: 0, lastLine: JSON.stringify({ status: 'LIGHT_PASS_NOT_FULL_GATE', head }) } : null); },
      pregateRedEvidence: (_pr, _host, _path, ms) => { clock += ms ?? 5_000; if (clock - from > 4_000) late++; return null; }, // a server that is gone answers nothing until the time is over
      openPrsStrict: () => { if (!list) throw new Error('the list cannot be read'); return { fetchedAt, prs: [{ number: 31, isDraft: true }, { number: 40, isDraft: false }, { number: 41, isDraft: true }, ...OLD.map(number => ({ number, isDraft: false }))] as never }; },
      prView: pr => { views.push(pr); return { state: 'OPEN', isDraft: pr !== 40, head }; },
      mergedOnMain: pr => pr === 70, boards: () => ['0.4.26'], boardList: () => [], boardSet: () => false, throughput: () => ({ lands: 0, target: 0 }), brain: async () => null, accountPin: () => ({ account: null, why: 'sim' }),
      launch: () => ({ ok: false, detail: 'unused' }), readBatch: () => null, prReady: () => false, mail: () => false } };
    const state = (pr: number) => readLedger(d).pregates[String(pr)]!.state, look = () => { from = clock; nodePregate(d); return clock - from; };
    const spent = look(), first = [spent <= 8_000, [...starts], state(50), state(41)];
    // 70 and 8 are missing from one list: they stay. The next list does not have them either: out, without a question to GitHub.
    const once = [state(70), state(GONE)]; fetchedAt += 120_000; look(); const twice = [state(70), state(GONE), starts.includes(70), views.length];
    // Every old red gets its turn; after three looks at nothing it is measured again, not asked for ever, and only once a day.
    for (let i = 0; i < 40; i++) look();
    const old = OLD.map(state).filter(s => s === 'red').length, again = OLD.every(pr => starts.includes(pr));
    const u = readLedger(d); u.pregates['1'] = { ...u.pregates['1']!, state: 'red', host: 'gone' }; writeFileSync(join(dir, 'ledger.json'), JSON.stringify(u));
    starts.length = 0; for (let i = 0; i < 4; i++) look(); const sameDay = [state(1), starts.length];
    // The list cannot be read: by number, and nobody leaves the line.
    list = false; const l = readLedger(d); l.pregates = Object.fromEntries([row(60, 'queued'), row(61, 'queued')]) as never; writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l)); starts.length = 0; look();
    const got = { late, first, once, twice, old, again, sameDay, unread: [...starts] }, want = { late: 0, first: [true, [40, 31], 'pass', 'queued'], once: ['queued', 'red'], twice: ['merged', 'closed', false, 0], old: 0, again: true, sameDay: ['error', 0], unread: [60, 61] };
    ctx.recorder.event('fleet.gate-look', { starts: starts.length });
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'The look did not fill the rooms', diff: `expected ${JSON.stringify(want)} got ${JSON.stringify(got)}` };
  },
}];
