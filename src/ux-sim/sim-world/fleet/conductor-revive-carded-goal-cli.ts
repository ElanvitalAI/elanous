import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { ledgerPath, liveDeps, nodeVerify, nodeWrite, readLedger, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { kindOf } from '../../../kit/fleet-conductor/index.js';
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
      || ids.slice(1).some(cell => JSON.stringify(after[cell]) !== JSON.stringify(goals[cell]))) {
      return { ok: false, diff: 'The targeted row did not reenter routing with a fresh attempt and its original authoring budget.' };
    }
    const audit = snapshot()[1]?.trim().split('\n').map(line => JSON.parse(line));
    if (audit?.length !== 1 || audit[0]?.kind !== 'goal-revived' || audit[0]?.cell !== id || audit[0]?.by !== 'OP')
      return { ok: false, diff: 'The successful retry must emit one attributable audit event.' };
    const repeat = refused(id, 'OP', 'open', 'is not a carded fleet goal');
    if (repeat) return { ok: false, diff: repeat };
    const written = await nodeWrite({ ...deps, ports: { ...deps.ports, brain: async () => null } });
    const verified = nodeVerify(deps);
    const row = readLedger(deps).goals[id];
    ctx.recorder.event('revive-verified', { written, verified, status: row?.status });
    return row?.status === 'verified' && row.goal?.includes('## CONTRACT')
      ? { ok: true } : { ok: false, diff: JSON.stringify({ written, verified }) };
  },
}];
