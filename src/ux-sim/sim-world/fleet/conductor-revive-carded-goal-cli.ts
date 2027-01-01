import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { ledgerPath, liveDeps, nodeVerify, nodeWrite, readLedger, reviveCardedGoal, reviveCardedGoalInTurn, saveLedger, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { kindOf } from '../../../kit/fleet-conductor/index.js';
import { endTurn, tryTurn, turnHolder } from '../../../kit/fleet-conductor/turn.js';
import { TEXT_REFUSED } from '../../../worker/launch-door.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CONDUCTOR-REVIVE-CARDED-GOAL-CLI',
  title: 'The fleet conductor retries one spent card after the goal contract repair',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'conductor-revive');
    const seatState = join(root, 'seat-state', 'OP');
    const deps = liveDeps({ input: { vars: { stateRoot: root, seatState } } });
    const ids = [45409, 45371, 45390, 45384].map(pr => `LAND-REPAIR-${pr}`);
    const [id] = ids as [string, ...string[]];
    const head = 'a'.repeat(40);
    const goals = Object.fromEntries(ids.map(cell => [cell, {
      id: cell, version: '0.4.14', kind: kindOf(cell, deps.policy), world: 'land', priority: 'P1',
      title: 'Repair the PR', done: 'The PR has a passing focused gate',
      route: 'goal', why: 'launch-contract-refused · retries spent', status: 'carded',
      attempts: deps.policy.placement.retryMax, at: '2026-12-12T00:00:00Z', triedHosts: [],
      goal: 'Old launch text missing the contract', summary: 'launch rejected: missing ## CONTRACT',
      reauthors: 1,
    } satisfies GoalRow]));
    const ledger = ledgerPath(deps);
    const events = join(deps.dir, 'events.jsonl');
    const lock = join(deps.dir, 'conductor.lock');
    const fakeBin = join(root, 'bin');
    mkdirSync(fakeBin, { recursive: true });
    mkdirSync(dirname(ledger), { recursive: true });
    mkdirSync(deps.policy.ship.cwd.replace('{seatState}', seatState), { recursive: true });
    // Only the GitHub transport is synthetic. Unexpected calls fail locally.
    writeFileSync(join(fakeBin, 'gh'), `#!/bin/sh
[ "$1 $2 $3" = "pr view 45409" ] || exit 1
case "$REVIVE_REPLY" in
  open) state=OPEN ;;
  closed) state=CLOSED ;;
  *) exit 1 ;;
esac
printf '{"state":"%s","isDraft":true,"headRefOid":"${head}"}\\n' "$state"
`, { mode: 0o700 });
    const cmd = (cell: string, seat: string, reply: string) => spawnElanousSync([
      '--config-dir', root, 'autopilot', 'goal', 'revive', cell,
    ], {
      stateDir: root, encoding: 'utf8',
      env: { NODE_ENV: process.env.NODE_ENV ?? 'test', PATH: `${fakeBin}:${process.env.PATH}`, HOME: root, ELANOUS_SEAT_STATE: seatState, ELANOUS_TRACK: seat, REVIVE_REPLY: reply },
    });
    // The text of a card is kept in a file of its own and comes back as the last field: the order of the fields does not count.
    const plain = (row: unknown) => JSON.parse(JSON.stringify(row)) as unknown;
    const snapshot = () => [ledger, events, lock].map(path => existsSync(path) ? readFileSync(path, 'utf8') : null);
    const seed = (rows: Record<string, GoalRow>) => writeFileSync(ledger, JSON.stringify({ goals: rows, batches: {}, pregates: {} }));
    const refused = (cell: string, seat: string, reply: string, reason: string) => {
      const before = snapshot();
      const r = cmd(cell, seat, reply);
      const errors = String(r.stderr).trim().split('\n').filter(line => line.startsWith('autopilot goal revive:'));
      const unchanged = JSON.stringify(snapshot()) === JSON.stringify(before);
      ctx.recorder.event('revive-refusal', { cell, seat, status: r.status, errors, unchanged });
      return r.status === 2 && errors.length === 1 && errors[0]!.includes(reason) && unchanged
        ? null : `${reason}: exit=${r.status} unchanged=${unchanged}\n${r.stdout}${r.stderr}`;
    };
    seed({});
    const empty = refused(id, 'OP', 'open', 'conductor ledger is empty');
    if (empty) return { ok: false, diff: empty };
    seed(goals);
    for (const [cell, seat, reply, reason] of [
      ['MISSING', 'OP', 'open', 'unknown conductor goal'],
      [id, 'OP', 'silent', 'PR #45409 did not respond'],
      [id, 'OP', 'closed', 'PR #45409 is CLOSED'],
      [id, 'TC', 'open', 'HQ seat permission required'],
    ] as const) {
      const diff = refused(cell, seat, reply, reason);
      if (diff) return { ok: false, diff };
    }
    writeFileSync(lock, JSON.stringify({ run: 'live-tick', at: new Date().toISOString() }));
    const busy = refused(id, 'OP', 'open', 'conductor ledger is busy');
    if (busy) return { ok: false, diff: busy };
    rmSync(lock);
    const ok = cmd(id, 'OP', 'open');
    const after = readLedger(deps).goals;
    ctx.recorder.event('revive', { cell: id, exit: ok.status, row: after[id] });
    if (ok.status !== 0 || !String(ok.stdout).includes(`${id} → routed`)) return { ok: false, diff: `revive exit=${ok.status}\n${ok.stdout}${ok.stderr}` };
    if (after[id]?.status !== 'routed' || after[id].attempts !== 0 || after[id].revived?.attempts !== deps.policy.placement.retryMax
      || after[id].reauthors !== 2 || after[id].goal !== undefined || after[id].repairHead !== head
      || ids.slice(1).some(cell => !isDeepStrictEqual(plain(after[cell]), plain(goals[cell])))) {
      return { ok: false, diff: 'The targeted row did not reenter routing with a fresh attempt and its original authoring budget.' };
    }
    const audit = snapshot()[1]?.trim().split('\n').map(line => JSON.parse(line));
    if (audit?.length !== 1 || audit[0]?.kind !== 'goal-revived' || audit[0]?.cell !== id || audit[0]?.by !== 'OP')
      return { ok: false, diff: 'The successful retry must emit one attributable audit event.' };
    // A goal that is no repair of a pull request goes out again when the launch door misread its text, with that text and the saved work, and only then.
    const door = `${TEXT_REFUSED} (recursive rm): > it tried and this failed: rm -r x`, saved = { branch: 'park/PART/1', host: 'a', head, ref: 'refs/x', at: '2026-12-29T00:00:00Z' } as never;
    const part = (cell: string, more: Partial<GoalRow>): GoalRow => ({ ...goals[id]!, id: cell, kind: 'implement', goal: 'Task: finish the part', summary: door, why: 'infra failures 7×', infraRequeues: 7, resumedFrom: saved, ...more });
    const parts = { PART: part('PART', {}), OWN: part('OWN', { goal: 'Task: finish the part\nRun `rm -rf build && bun test`.' }), OTHER: part('OTHER', { summary: 'no space left on device' }) };
    seed({ ...parts, [id]: after[id]! });
    // The command was run above; these go through the same function, which asks GitHub nothing for them.
    const revive = (cell: string) => { const was = snapshot(); try { reviveCardedGoal(deps, cell, 'OP', () => { throw new Error('GitHub was asked'); }); return 'out'; } catch (e) { return `${String(e)} · unchanged=${JSON.stringify(snapshot()) === JSON.stringify(was)}`; } };
    const said = { OWN: revive('OWN'), OTHER: revive('OTHER'), PART: revive('PART') }, back = readLedger(deps).goals.PART;
    ctx.recorder.event('revive-door', { said, row: back });
    if (!/would be refused again.*unchanged=true$/u.test(said.OWN) || !/did not end it for its text.*unchanged=true$/u.test(said.OTHER) || said.PART !== 'out' || back?.status !== 'verified' || back.goal !== parts.PART.goal
      || back.infraRequeues !== 0 || JSON.stringify(back.resumedFrom) !== JSON.stringify(saved) || back.triedHosts.length || back.reauthors !== 1)
      return { ok: false, diff: JSON.stringify({ said, back }) };
    // A round is at work and gives turns between its steps: the card goes out without waiting for the end of the round, after the step that holds the ledger.
    const round = JSON.stringify({ run: 'live-round', at: new Date().toISOString(), turns: true }), step = { dir: deps.dir, runId: 'live-round' };
    seed({ ...parts, [id]: after[id]! }); writeFileSync(lock, round);
    const between = cmd('PART', 'OP', 'silent'), sent = readLedger(deps).goals.PART?.status;
    seed({ ...parts, [id]: after[id]! });
    if (!tryTurn(step)) return { ok: false, diff: 'the round could not take its step' };
    const late = () => reviveCardedGoalInTurn(deps, 'PART', 'OP', () => { throw new Error('GitHub was asked'); }, 400).then(() => 'out', e => String(e));
    const kept = snapshot(), shut = await late(), same = JSON.stringify(snapshot()) === JSON.stringify(kept);
    const waits = reviveCardedGoalInTurn(deps, 'PART', 'OP', () => { throw new Error('GitHub was asked'); }, 20_000);
    await Bun.sleep(400); const during = readLedger(deps).goals.PART?.status;
    endTurn(step); await waits;
    const turns = { exit: between.status, sent, shut, same, during, then: readLedger(deps).goals.PART?.status, round: readFileSync(lock, 'utf8') === round, free: tryTurn(step) };
    endTurn(step); rmSync(lock);
    // No round at all: it writes with the turn, so nobody who takes only the turn (a start result, a loan of a seat) can write beside it.
    seed({ ...parts, [id]: after[id]! });
    let writer: string | undefined; const watched = { ...deps, policy: Object.defineProperty({ ...deps.policy }, 'ledger', { get: () => { writer = turnHolder(deps)?.run; return deps.policy.ledger; } }) };
    await reviveCardedGoalInTurn(watched, 'PART', 'OP', () => { throw new Error('GitHub was asked'); }, 400);
    if (writer !== deps.runId || turnHolder(deps) || existsSync(lock)) return { ok: false, diff: `the revival wrote while ${writer ?? 'nobody'} had the turn` };
    // Somebody wrote between a read and its write: a step of a round says so, and a single write is refused with nothing written.
    const mine = readLedger(deps), said2 = () => readFileSync(events, 'utf8').split('\n').filter(x => x.includes('ledger-newer-on-disk')).map(x => (JSON.parse(x) as { refused: boolean }).refused);
    saveLedger(deps, mine); const quiet = said2();   // its own write is no other one's
    seed({ ...parts, [id]: after[id]!, LATER: { ...after[id]!, id: 'LATER' } });
    let no = ''; try { saveLedger({ ...deps, refuseNewer: true }, mine); } catch (e) { no = String(e); }
    const later = !!readLedger(deps).goals.LATER; saveLedger(deps, mine);
    if (quiet.length || !/changed since it was read/u.test(no) || !later || !isDeepStrictEqual(said2(), [true, false])) return { ok: false, diff: JSON.stringify({ quiet, no, later, said: said2() }) };
    ctx.recorder.event('revive-between-steps', turns);
    if (!isDeepStrictEqual(turns, { exit: 0, sent: 'verified', shut: 'Error: conductor ledger is busy (live-round)', same: true, during: 'carded', then: 'verified', round: true, free: true }))
      return { ok: false, diff: `${JSON.stringify(turns)}\n${between.stdout}${between.stderr}`.slice(0, 2000) };
    seed({ ...parts, [id]: after[id]! });
    const repeat = refused(id, 'OP', 'open', 'is not a carded fleet goal');
    if (repeat) return { ok: false, diff: repeat };
    const written = await nodeWrite({ ...deps, ports: { ...deps.ports, brain: async () => null, openPrs: () => [] } });
    const verified = nodeVerify(deps);
    const row = readLedger(deps).goals[id];
    ctx.recorder.event('revive-verified', { written, verified, status: row?.status });
    return row?.status === 'verified' && row.goal?.includes('## CONTRACT')
      ? { ok: true } : { ok: false, diff: JSON.stringify({ written, verified }) };
  },
}];
