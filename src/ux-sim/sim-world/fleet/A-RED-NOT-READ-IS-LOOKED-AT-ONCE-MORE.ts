// A-RED-NOT-READ-IS-LOOKED-AT-ONCE-MORE — a check row that ended «its red on <server> can no longer be read» is read once more,
// once a head, and the normal road decides: a real red becomes a repair goal, an unfinished check is measured again. A closed pull
// request, another kind of error and a row that was looked at already stay as they are.
// Drives nodePregate against played ports in ctx.universeRoot (the reader of the red is a port: here it answers what HQ keeps).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePregate, readLedger, type ConductorDeps, type PregateRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
const NOT_READ = 'Its red on gate-b can no longer be read';
// one pull request for each case
const REAL = 70001, UNFINISHED = 70002, CLOSED = 70003, OTHER = 70004, STILL_GONE = 70005;
const head = (pr: number): string => String(pr % 10).repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-RED-NOT-READ-IS-LOOKED-AT-ONCE-MORE',
  title: 'A row whose red could not be read is looked at once more, once a head, and then goes the normal road',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-31T06:00:00Z');
    // what HQ keeps of each first red (the reader answers with it; for one pull request the receipt is gone)
    const kept = new Map<number, { path: string; lastLine: string; receipt: string; focused: string }>();
    const keep = (pr: number, failure: string, steps: Array<{ name: string; exit: number }>, focused = '') => {
      const path = `/hq/evidence/PREGATE-RED/${pr}-${head(pr).slice(0, 12)}-gate-a/receipt.json`;
      const receipt = JSON.stringify({ pr, head: head(pr), status: 'RED', failure, steps, rawSha256: { 'focused.raw': sha256(focused) } });
      kept.set(pr, { path, lastLine: JSON.stringify({ status: 'RED', head: head(pr), receipt: path, receiptSha256: sha256(receipt) }), receipt, focused });
    };
    keep(REAL, 'FOCUSED_NEW_FAILURE', [{ name: 'frozen-install', exit: 0 }, { name: 'focused', exit: 1 }, { name: 'baseline-focused', exit: 0 }],
      'src/made-up.test.ts:\n(fail) made-up invariant [1.20ms]\nerror: expect(1).toBe(2)\n\n 0 pass\n 1 fail\n');
    keep(UNFINISHED, 'FOCUSED_RESULT_INCOMPLETE', [{ name: 'merge-main', exit: 0 }, { name: 'focused', exit: 1 }]);
    keep(CLOSED, 'FOCUSED_RESULT_INCOMPLETE', [{ name: 'focused', exit: 1 }]);
    keep(OTHER, 'FOCUSED_NEW_FAILURE', [{ name: 'focused', exit: 1 }]);
    keep(STILL_GONE, 'FOCUSED_NEW_FAILURE', [{ name: 'focused', exit: 1 }]);
    const unreadable = new Set<number>([STILL_GONE]);

    const ended = (pr: number, more: Partial<PregateRow> = {}): PregateRow => ({ pr, head: head(pr), state: 'error', why: NOT_READ, cell: null, world: null, version: '0.4.34',
      host: 'gate-b', tried: ['gate-a', 'gate-b'], requeues: 1, at: new Date(+now - 3_600_000).toISOString(), startedAt: new Date(+now - 3_000_000).toISOString(), redAgainAt: new Date(+now - 3_000_000).toISOString(), ...more });
    const pregates: Record<string, PregateRow> = {
      [REAL]: ended(REAL), [UNFINISHED]: ended(UNFINISHED), [CLOSED]: ended(CLOSED),
      [OTHER]: ended(OTHER, { why: 'Bun test timeout retry budget exhausted' }), [STILL_GONE]: ended(STILL_GONE),
    };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates }));

    const open = [REAL, UNFINISHED, OTHER, STILL_GONE];   // #70003 was closed
    const starts: Array<[number, string]> = [], asked: number[] = [];
    const policy = loadFleetConductorPolicy();
    const deps = (at: Date): ConductorDeps => ({ dir, now: at, runId: `sim-${at.toISOString()}`, policy, deferLaunch: false, ports: {
      hosts: (purpose) => (purpose === policy.pregate.purpose ? ['gate-a', 'gate-b', 'gate-c'] : ['worker-1']),
      pregateFacts: () => ({ cpus: 8, load1: 0.5, ramFreeMb: 16384 }),
      batchHost: (hostname) => ({ hostname, totalRamMb: 16384, freeRamMb: 16384, cpus: 8, load1: 0.5 }),
      pregatePoll: (pr) => { const entry = kept.get(pr); return entry ? { rc: 1, lastLine: entry.lastLine } : null; },
      pregateRedEvidence: (pr, _host, path) => { asked.push(pr); const entry = kept.get(pr); return entry && entry.path === path && !unreadable.has(pr) ? { receipt: entry.receipt, focused: entry.focused } : null; },
      pregateStart: (pr, host) => { starts.push([pr, host]); return { ok: true, detail: 'started' }; },
      prView: (pr) => (open.includes(pr) ? { state: 'OPEN', isDraft: true, head: head(pr), branch: `fleet/draft-${pr}` } : { state: 'CLOSED', isDraft: true, head: head(pr), branch: `fleet/draft-${pr}` }),
      openPrs: () => open.map(number => ({ number, state: 'OPEN', isDraft: true, head: head(number), branch: `fleet/draft-${number}`, files: [{ path: 'src/made-up.ts' }] })),
      openPrsStrict: () => ({ prs: open.map(number => ({ number, headRefOid: head(number), headRefName: `fleet/draft-${number}`, isDraft: true })), fetchedAt: +at }),
      boards: () => ['0.4.34'], boardList: () => [], boardSet: () => false, throughput: () => ({ lands: 0, target: 0 }),
      brain: async () => null, accountPin: () => ({ account: 'acct-1', why: 'sim' }), launch: () => ({ ok: true, batchId: 'batch-1', detail: 'ok' }),
      readBatch: () => null, prReady: () => false, mail: () => true,
    } as ConductorDeps['ports'] });
    const events = (): Array<Record<string, unknown>> => { try { return readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>); } catch { return []; } };
    const looked = () => events().filter(e => e.kind === 'pregate-red-looked-again').map(e => Number(e.pr)).sort();

    // Round 1: the three rows of open pull requests that ended «cannot be read» are looked at once more.
    nodePregate(deps(new Date(+now + 60_000)));
    let l = readLedger(deps(now));
    assert.deepEqual(looked(), [REAL, UNFINISHED, STILL_GONE], 'not exactly the rows whose red could not be read were looked at again');
    // a real red → a repair goal
    assert.ok(l.goals[`LAND-REPAIR-${REAL}`], `a real red that is read now did not become a repair goal · ${JSON.stringify(l.pregates[String(REAL)])}`);
    // an unfinished check → measured again on another server, no repair goal
    assert.equal(l.goals[`LAND-REPAIR-${UNFINISHED}`], undefined, 'an unfinished check became a repair goal');
    assert.equal(events().filter(e => e.kind === 'pregate-asked-again' && e.pr === UNFINISHED).length, 1, 'an unfinished check was not asked again');
    assert.ok(starts.some(([pr, host]) => pr === UNFINISHED && host === 'gate-c'), `the unfinished check did not start on a server it had not been on · ${JSON.stringify(starts)}`);
    // a closed pull request and another kind of error are not touched
    assert.deepEqual([l.pregates[String(CLOSED)]?.state, l.pregates[String(CLOSED)]?.why], ['error', NOT_READ], 'the row of a closed pull request was touched');
    assert.deepEqual([l.pregates[String(OTHER)]?.state, l.pregates[String(OTHER)]?.why], ['error', 'Bun test timeout retry budget exhausted'], 'another kind of error was looked at again');
    assert.ok(!asked.includes(CLOSED) && !asked.includes(OTHER), 'the red of an untouched row was read');

    // Rounds 2 to 4: the one that is still not readable ends as before, and nothing is looked at a second time.
    for (let minute = 2; minute <= 5; minute += 1) nodePregate(deps(new Date(+now + minute * 60_000)));
    l = readLedger(deps(now));
    assert.deepEqual([l.pregates[String(STILL_GONE)]?.state, l.pregates[String(STILL_GONE)]?.why], ['error', NOT_READ], 'a red that is still not readable did not end as before');
    assert.deepEqual(looked(), [REAL, UNFINISHED, STILL_GONE], 'a row was looked at a second time for the same head');
    assert.equal(l.goals[`LAND-REPAIR-${STILL_GONE}`], undefined, 'a red nobody read became a repair goal');

    ctx.recorder.event('red-not-read.looked-again', { looked: looked(), repair: !!l.goals[`LAND-REPAIR-${REAL}`], measuredAgain: starts.filter(([pr]) => pr === UNFINISHED), untouched: [CLOSED, OTHER], stillGone: l.pregates[String(STILL_GONE)]?.state });
    return { ok: true };
  },
}];
