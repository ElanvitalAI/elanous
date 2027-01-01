// THE-LEDGER-IS-CHECKED-AGAINST-THE-MACHINES (대표 31 December: «I doubt that the ledgers are kept right»). The hand comparison of that
// evening, as a check that runs by itself: once an hour each active row is read from its machine, a few at a time; the look names
// what differs; a name that still differs at the third look is told once and rises once; a reading that agrees again ends it.
// Here a small played world is looked at over several hours, with the real policy values. Nothing is written to any ledger: the
// check has no port for it.
import assert from 'node:assert/strict';
import { ENDS, ledgerCheckRound, loadLedgerCheckPolicy, parseReading, rowsToRead, type CloudSeen, type LedgerCheckState, type LedgerRow, type Letter, type LookRow, type MachineReading } from '../../../guardian/ledger-check.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'THE-LEDGER-IS-CHECKED-AGAINST-THE-MACHINES',
  title: 'Once an hour the world ledger is compared with the machines themselves; what still differs at the third look is told once',
  async run(ctx) {
    const p = loadLedgerCheckPolicy();
    assert.ok(p, 'the policy has no values for the check, so it would never run');
    const T0 = Date.parse('2027-01-01T03:00:00Z'), hour = p.everyMin * 60_000;
    const old = new Date(T0 - 5 * 86_400_000).toISOString();
    const rows: LedgerRow[] = [
      { host: 'made-up-hq', hq: true, health: 'healthy', tags: [], diskFreeGb: 600, memAvailGb: 50, registeredAt: old },
      { host: 'made-up-own', health: 'healthy', tags: [], diskFreeGb: 100, memAvailGb: 40, registeredAt: old },
      { host: 'made-up-spot', health: 'healthy', tags: ['billing:spot', 'cloud:gcp'], diskFreeGb: 50, memAvailGb: 58, registeredAt: old },
      { host: 'made-up-spot-not-running', health: 'healthy', tags: ['billing:spot', 'cloud:gcp'], diskFreeGb: 50, memAvailGb: 58, registeredAt: old },
      { host: 'made-up-service', health: 'unhealthy', tags: ['cloud:gcp'], registeredAt: old },                       // kept, not a spot, does not answer
      { host: 'made-up-young', health: 'healthy', tags: ['billing:spot', 'cloud:gcp'], diskFreeGb: 50, memAvailGb: 58, registeredAt: new Date(T0 - (p.youngMin - 5) * 60_000).toISOString() },
      { host: 'made-up-ending', health: 'unhealthy', tags: ['billing:spot', 'cloud:gcp'], diskFreeGb: 1, memAvailGb: 1, registeredAt: old },
      { host: 'made-up-standby', health: 'reserved', tags: ['cloud:gcp'], diskFreeGb: 999, memAvailGb: 999, registeredAt: old },
    ];
    const cloud: CloudSeen = { measured: ['gcp'], running: [{ host: 'made-up-spot', provider: 'gcp' }, { host: 'made-up-service', provider: 'gcp' }, { host: 'made-up-young', provider: 'gcp' },
      { host: 'made-up-ending', provider: 'gcp' }, { host: 'made-up-nobody-knows', provider: 'gcp' }] };
    // what the machines say; the spot's memory is far off until it is repaired below
    let spotMemory = 20;
    const machine = (host: string, at: string): MachineReading => host === 'made-up-service' ? { host, answered: false, at }
      : host === 'made-up-hq' ? { host, answered: true, at, diskFreeGb: 598, memAvailGb: 47, build: 'made-up-build' }
        : host === 'made-up-own' ? { host, answered: true, at, diskFreeGb: 101, memAvailGb: 38, build: 'made-up-build', noticeGoneBy: new Date(T0 - 20 * 3_600_000).toISOString() }
          : host === 'made-up-spot' ? { host, answered: true, at, diskFreeGb: 49, memAvailGb: spotMemory, build: 'made-up-build' }
            : host === 'made-up-young' ? { host, answered: true, at, diskFreeGb: 50, memAvailGb: 58, build: 'made-up-build' }   // read from the second look on, when it is no longer young, and right
            : { host, answered: true, at, diskFreeGb: 50, memAvailGb: 58, build: 'an-older-build' };
    let state: LedgerCheckState = { names: {} }, clock = T0;
    const asked: string[] = [];
    const round = async (rounds = 1, readsBeforeTimeIsOver = Infinity) => {
      let out: { row: LookRow | null; letters: Letter[]; partial: string | null } = { row: null, letters: [], partial: null }, reads = 0;
      for (let i = 0; i < rounds; i++) {
        const r = await ledgerCheckRound(state, rows, 'made-up-build', cloud, { now: () => clock, hasTime: () => reads < readsBeforeTimeIsOver,
          read: async host => { asked.push(host); reads++; return machine(host, new Date(clock).toISOString()); } }, p);
        state = r.state; out = { row: r.row ?? out.row, letters: [...out.letters, ...r.letters], partial: r.partial };
      }
      return out;
    };
    const to = (letters: Letter[], seat: string) => letters.filter(l => l.to === seat).map(l => l.key.split(':')[2]!.replace('|', ' ')).sort();   // «<machine> <what differs>»

    // E1: which rows are read at all: not the standby, the young or the ending one
    assert.deepEqual(rowsToRead(rows, T0, p).map(r => r.host), ['made-up-hq', 'made-up-own', 'made-up-spot', 'made-up-spot-not-running', 'made-up-service'], 'E1: a standby, young or ending row is read, or a real one is not');

    // C1: a round with little time reads a few and says so; the next round goes on from where it stopped and reads nobody twice
    const first = await round(1, p.atOnce);
    assert.equal(first.row, null, 'C1: a look that is not finished wrote its row');
    assert.match(first.partial ?? '', new RegExp(`looked at ${p.atOnce} of 5`, 'u'), `C1: the half look does not say how far it came · ${first.partial}`);
    const look1 = await round();
    assert.equal(asked.length, 5, `C1: a machine was read twice or not at all · ${asked.join(',')}`);
    assert.ok(look1.row, 'C1: the look did not finish in the next round');
    // C2: the look's row: counts AND names
    const row = look1.row!;
    assert.deepEqual([row.lookedAt, row.of, row.answered, row.diskRight, row.memoryRight, row.buildSame, row.buildRead], [5, 5, 4, 4, 3, 3, 4], `C2: ${row.line}`);
    assert.deepEqual(row.clouds, { running: 5, unknown: ['made-up-nobody-knows'], gone: ['made-up-spot-not-running'] });
    for (const part of ['silent: made-up-service', 'memory right 3 of 4 (differs: made-up-spot)', 'differs: made-up-spot-not-running', 'unknown to the ledger: made-up-nobody-knows',
      'in the ledger but not running: made-up-spot-not-running', 'leftover notice on: made-up-own', 'not compared: roles']) assert.ok(row.line.includes(part), `C2: the line does not say «${part}» · ${row.line}`);
    // C3: at the first look only what cannot be a passing moment is told: a leftover notice and a machine nobody knows
    assert.deepEqual(to(look1.letters, p.askTo), ['made-up-nobody-knows cloud-unknown', 'made-up-own notice-past'], `C3: ${JSON.stringify(look1.letters.map(l => l.key))}`);
    assert.ok(look1.letters.every(l => l.body.endsWith(ENDS)), 'C3: a letter does not say how it ends');

    // E2: inside the hour nothing is read and nothing is said
    clock = T0 + hour / 2; const before = asked.length;
    assert.deepEqual(await round(), { row: null, letters: [], partial: null });
    assert.equal(asked.length, before, 'E2: a machine was read before the hour was over');

    // C4: second look: no number is told yet; the two first letters rise once (the policy's time is over), to the other seat
    clock = T0 + hour; const look2 = await round();
    assert.deepEqual(to(look2.letters, p.askTo), [], 'C4: a number was told at the second look');
    assert.deepEqual(to(look2.letters, p.riseTo), ['made-up-nobody-knows cloud-unknown', 'made-up-own notice-past'], `C4: ${JSON.stringify(look2.letters.map(l => l.key))}`);
    assert.ok(look2.letters.every(l => l.body.startsWith(`${p.askTo} was asked at `)), 'C4: a risen letter does not say who was asked and when');

    // C5: third look: what still differs is told once, each with its name
    clock = T0 + 2 * hour; const look3 = await round();
    assert.deepEqual(to(look3.letters, p.askTo), ['made-up-service no-answer', 'made-up-spot memory', 'made-up-spot-not-running build', 'made-up-spot-not-running cloud-gone'], `C5: ${JSON.stringify(look3.letters.map(l => l.key))}`);
    assert.deepEqual(to(look3.letters, p.riseTo), [], 'C5: a letter rose a second time');
    const memory = look3.letters.find(l => l.key.includes('made-up-spot|memory'))!.body;
    assert.ok(memory.includes('the ledger says «58 GB», the machine says «20 GB»'), `C5: the letter does not carry both numbers · ${memory}`);

    // C6: a reading that agrees again ends it without a word; the others rise once
    spotMemory = 57; clock = T0 + 3 * hour; const look4 = await round();
    assert.equal(state.names['made-up-spot|memory'], undefined, 'C6: a number that agrees again is still held as a difference');
    assert.deepEqual(to(look4.letters, p.riseTo), ['made-up-service no-answer', 'made-up-spot-not-running build', 'made-up-spot-not-running cloud-gone']);
    assert.deepEqual(to(look4.letters, p.askTo), []);
    clock = T0 + 4 * hour; assert.deepEqual((await round()).letters, [], 'C6: something was said again while nothing changed');

    // E3: a machine that stays silent is told again after the policy's days, and not before
    clock = T0 + 2 * hour + p.silentAgainDays * 86_400_000 - hour; assert.deepEqual(to((await round()).letters, p.askTo), []);
    clock += hour; assert.deepEqual(to((await round()).letters, p.askTo), ['made-up-service no-answer'], 'E3: a machine silent for a week was not told again');

    // E4: the reading itself: a line that is missing leaves its number unread, never zero; no answer is no reading
    const read = parseReading('m', 'now', 0, 'disk_kb=104857600\nmem_kb=\nbuild=made-up-build\nnotice={"schema":1,"provider":"park","goneBy":"2026-12-31T01:30:03.374Z"}\n');
    assert.deepEqual([read.answered, read.diskFreeGb, read.memAvailGb, read.build, read.noticeGoneBy], [true, 100, null, 'made-up-build', '2026-12-31T01:30:03.374Z']);
    assert.equal(parseReading('m', 'now', 255, '').answered, false);
    assert.equal(parseReading('m', 'now', 0, 'something else\n').answered, false);

    ctx.recorder.event('ledger-check.looks', { line: row.line, letters: look1.letters.length + look2.letters.length + look3.letters.length + look4.letters.length });
    return { ok: true };
  },
}];
