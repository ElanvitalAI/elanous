// CHECK-RED-REACHES-REPAIR: on 12-23 12 red checks were the landing audit's first class, «no rule, no owner», and half of their repair goals
// had ended on an older head. The real audit picks the PRs and runs the real command; only GitHub's answer is fake.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { ledgerPath, liveDeps, readLedger, saveLedger, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { repairAgainDoor, repairAgainManyDoor } from '../../../kit/fleet-conductor/repair-again.js';
import { tryTurn, endTurn } from '../../../kit/fleet-conductor/turn.js';
import { runAudit } from '../../../kit/landing-audit/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHECK-RED-REACHES-REPAIR',
  title: 'A PR whose check is red gets its ended repair goal back, with the names of what fails on this head',
  async run({ universeRoot: root, recorder }) {
    const seatState = join(root, 'seat-state'), now = Date.now(), at = new Date(now - 60_000).toISOString();
    const head = (pr: number) => String(pr).repeat(10).slice(0, 40);
    const [ENDED, WAITING, NEW, MOVED, SPENT] = [70001, 70002, 70003, 70004, 70005] as const, prs = [ENDED, WAITING, NEW, MOVED, SPENT];
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph/ledger.jsonl'), prs.map(pr => JSON.stringify({ at, pr, head: head(pr), event: 'decision', action: 'refuse', cls: 'pregate-red', why: 'pregate RED: focused=1 changed-tsc=1' })).join('\n') + '\n');
    const receipt = join(seatState, 'RES/evidence/PREGATE-RED', `${ENDED}-${head(ENDED).slice(0, 12)}-spot`);
    mkdirSync(receipt, { recursive: true });
    writeFileSync(join(receipt, 'receipt.json'), JSON.stringify({ pr: ENDED, head: head(ENDED), host: 'spot', mode: 'light', status: 'RED', mergedOk: true, focused: ['a.test.ts'],
      steps: [{ name: 'focused', exit: 1 }, { name: 'changed-tsc', exit: 1 }, { name: 'ratchet', exit: 1, missing: ['src/r.test.ts'] }] }));
    writeFileSync(join(receipt, 'focused.raw'), '(pass) fine [1ms]\n(fail) new one [2.10ms]\n(fail) red on main too [1.00ms]\n');
    writeFileSync(join(receipt, 'baseline-focused.raw'), '(fail) red on main too [1.00ms]\n');
    writeFileSync(join(receipt, 'changed-tsc.raw'), '[tsc-gate] FAIL\n  src/a.ts(3,7): error TS2345: Argument.\n');
    const deps = liveDeps({ input: { vars: { stateRoot: root, seatState } } });
    const d = { ...deps, runId: 'audit', ports: { ...deps.ports, prView: (pr: number) => ({ state: 'OPEN', isDraft: false, head: pr === MOVED ? 'f'.repeat(40) : head(pr) }) } } as typeof deps;
    const goal = (pr: number, status: string, more: Partial<GoalRow> = {}): GoalRow => ({ id: `LAND-REPAIR-${pr}`, version: '0.4.24', kind: 'land-repair', world: 'land', priority: 'P0', title: 'Repair', done: 'Green',
      route: 'goal', why: 'small cell', status, attempts: 1, at, triedHosts: ['h'], ...more } as GoalRow);
    saveLedger(d, { ...readLedger(d), goals: { [`LAND-REPAIR-${ENDED}`]: goal(ENDED, 'done', { reauthors: 1 }), [`LAND-REPAIR-${WAITING}`]: goal(WAITING, 'verified'),
      [`LAND-REPAIR-${SPENT}`]: goal(SPENT, 'carded', { reauthors: d.policy.autopsy.reauthorMax }) } });
    // The audit runs the real command in a process of its own for two PRs: one it starts, one that waits. Only GitHub's answer is fake.
    // The other PRs go through the same door in this process, because each command costs seconds.
    const bin = join(root, 'bin'); mkdirSync(bin, { recursive: true });
    mkdirSync(d.policy.ship.cwd.replace('{seatState}', seatState), { recursive: true });
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\n[ "$1 $2" = "pr view" ] || exit 1\ncase "$3" in\n${prs.map(pr => `${pr}) h=${pr === MOVED ? 'f'.repeat(40) : head(pr)} ;;`).join('\n')}\n*) exit 1 ;;\nesac\nprintf '{"state":"OPEN","isDraft":false,"headRefOid":"%s"}\\n' "$h"\n`, { mode: 0o700 });
    const audited = (minutes: number) => {
      const rc: Record<number, number | null> = {}, out: string[] = [];
      const a = runAudit({ stateRoot: root, nowMs: now + minutes * 60_000, run: argv => {
        if (argv[1] !== 'goal') return { rc: 0, out: '' };
        if (minutes || ![ENDED, WAITING].includes(Number(argv[3]) as 70001)) { rc[Number(argv[3])] = null; return { rc: 2, out: 'asked' }; }
        const r = spawnElanousSync(['--config-dir', root, ...argv], { stateDir: root, encoding: 'utf8',
          env: { NODE_ENV: process.env.NODE_ENV ?? 'test', PATH: `${bin}:${process.env.PATH}`, HOME: root, ELANOUS_SEAT_STATE: seatState, ELANOUS_TRACK: 'OP' } });
        rc[Number(argv[3])] = r.status; out.push(`${r.stdout}${r.stderr}`.trim().slice(-200));
        return { rc: r.status, out: out.at(-1)! };
      } });
      return { a, rc, out };
    };
    const { a: audit, rc: firstRc, out } = audited(0);
    if ('reason' in audit) return { ok: false, diff: audit.reason };
    const row = (pr: number) => readLedger(d).goals[`LAND-REPAIR-${pr}`];
    const ask = (pr: number, waitMs = 5_000) => repairAgainDoor(d, { pr, head: head(pr), by: 'COS', why: 'pregate RED: focused=1 changed-tsc=1' }, seatState, waitMs);
    const doors = [(await ask(NEW)).outcome, (await ask(MOVED)).outcome, (await ask(SPENT)).outcome];
    const [ended, fresh, waiting] = [row(ENDED)!, row(NEW)!, row(WAITING)!], untouched = [row(MOVED), row(SPENT)];
    // The goal that was in line ends without a green check: the next audit asks for it again. What was started is not asked twice.
    saveLedger(d, { ...readLedger(d), goals: { ...readLedger(d).goals, [waiting.id]: { ...waiting, status: 'done' } } });
    const second = Object.keys(audited(5).rc).map(Number).sort();
    const waited = (await ask(WAITING)).outcome;
    // The same head again, after the goal ended and somebody rewrote its text.
    saveLedger(d, { ...readLedger(d), goals: { ...readLedger(d).goals, [ended.id]: { ...row(ENDED)!, status: 'done', why: 'rewritten by the autopsy' } } });
    const again = await ask(ENDED);
    // A conductor run holds the ledger and gives turns: the door waits for the refill that has the turn now.
    writeFileSync(join(d.dir, 'conductor.lock'), JSON.stringify({ run: 'main', at: new Date().toISOString(), turns: true }));
    const other = { dir: d.dir, runId: 'refill' };
    if (!tryTurn(other)) return { ok: false, diff: 'the refill could not take its turn' };
    setTimeout(() => endTurn(other), 300);
    const turn = await ask(70007);
    writeFileSync(join(d.dir, 'conductor.lock'), JSON.stringify({ run: 'old build', at: new Date().toISOString() }));
    const shut = await ask(70006, 100);
    rmSync(join(d.dir, 'conductor.lock'));
    // REPAIR-MANY-ONE-TURN: a list in one turn — the same PR twice is started once, a moved PR is refused, the others still go in.
    const writes = () => readFileSync(join(d.dir, 'events.jsonl'), 'utf8').split('\n').filter(l => l.includes('"repair-again"')).length;
    const before = writes();
    const many = (await repairAgainManyDoor(d, [70008, 70008, MOVED, 70009].map(pr => ({ pr, head: head(pr), by: 'OP', why: 'pregate RED' })), seatState, 5_000)).map(r => r.outcome);
    const manyRows = [row(70008)?.status, row(70009)?.status, writes() - before];
    writeFileSync(ledgerPath(d), '{"goals":{"LAND-REPAIR-1":');
    const broken = await ask(70006), kept = readFileSync(ledgerPath(d), 'utf8') === '{"goals":{"LAND-REPAIR-1":';
    const seen = {
      class: [audit.first?.class, audit.first?.count], first: [firstRc[ENDED], firstRc[WAITING]], doors, second, waited, again: again.outcome, turn: turn.outcome, broken: [broken.outcome, kept],
      ended: [ended.status, ended.repairHead === head(ENDED), ended.reauthors, ended.attempts, ['new one', 'src/a.ts(3,7): error TS2345', 'ratchet: missing src/r.test.ts'].every(n => ended.done.includes(n)), ended.done.includes('red on main too')],
      fresh: [fresh.status, fresh.done.includes('focused=1 changed-tsc=1'), !!fresh.contract], untouched: [waiting.status, untouched[0] === undefined, untouched[1]!.status], shut: shut.outcome,
      many, manyRows,
    };
    recorder.event('check-red.repair', seen);
    const want = {
      class: ['check-red', 5], first: [0, 3], doors: ['routed', 'refused', 'refused'], second: [WAITING, NEW, MOVED, SPENT], waited: 'routed', again: 'refused', turn: 'routed', broken: ['refused', true],
      ended: ['routed', true, 2, 0, true, false], fresh: ['routed', true, true], untouched: ['verified', true, 'carded'], shut: 'refused',
      many: ['routed', 'in-line', 'refused', 'routed'], manyRows: ['routed', 'routed', 2],
    };
    return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: JSON.stringify({ seen, want, why: out }) };
  },
}];
