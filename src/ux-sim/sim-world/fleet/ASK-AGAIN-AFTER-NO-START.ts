// ASK-AGAIN-AFTER-NO-START — `eln harness ask <goal> --substrate fleet` a second time, through the real command, door and fleet ledger. Only the
// census of servers is given. A goal that ended before any body took it may be asked again; one that ran, waits or cannot be read may not.
import assert from 'node:assert/strict';
import { spyOn } from 'bun:test';
import { Command } from 'commander';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { launchRequestId, openLaunchRequestDoor } from '../../../execution-loop/launch-gate.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { fleetRowsOfRequest, installHarnessCliCommand } from '../../../harness/harness-cli-command.js';
import * as fleetAsk from '../../../self-dev/harness-ask-fleet.js';
import type { SimWorldScenario } from '../types.js';

interface Goal { id: string; status: string; requestId?: string; batch?: string; pr?: number; attempts?: number; triedHosts?: string[] }
interface Ledger { goals: Record<string, Goal>; batches: Record<string, unknown> }

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ASK-AGAIN-AFTER-NO-START',
  title: 'A goal that ended before a body took it can be asked for again',
  async run(ctx) {
    const root = ctx.universeRoot, dir = join(root, 'loop-agents', 'fleet-conductor'), file = join(dir, 'ledger.json');
    mkdirSync(dir, { recursive: true });
    const mode = process.env.ELANOUS_LAUNCH_DOOR_MODE, code = process.exitCode;
    process.env.ELANOUS_LAUNCH_DOOR_MODE = 'shadow'; setElanousConfigDir(root);
    const plan = spyOn(fleetAsk, 'liveAskFleetPlan').mockImplementation(async () => ({ substrate: 'fleet', host: 'pad-1', why: 'sim' }));
    const door = openLaunchRequestDoor({ root, source: 'cli-harness-ask', readFleetRows: fleetRowsOfRequest });
    const read = (): Ledger => JSON.parse(readFileSync(file, 'utf8')) as Ledger;
    const ask = async (path: string, ...extra: string[]): Promise<number> => {
      process.exitCode = 0;
      const program = new Command().exitOverride();
      installHarnessCliCommand(program, { registerSink: async () => {}, resolveSurface: async () => 'harness', ask: async () => {},
        launchGate: { readBudget: async () => ({ action: 'proceed', reasons: ['sim'] }), activeRuns: () => [], launchDoor: door } });
      await program.parseAsync(['node', 'elanous', 'harness', 'ask', path, '--substrate', 'fleet', '--json', ...extra]);
      return Number(process.exitCode ?? 0);
    };
    /** A goal document that was asked for once, and its goal in the fleet's ledger. */
    const asked = async (name: string) => {
      const path = join(root, `GOAL-${name}.md`);
      const body = [`# ${name}`, '', '## 골 계약', '### 완료선', '- M1: Prove it · 증거: sim', '### 범위 밖=FU', '- 없음', '### 검증 예산', '- 원격 1 · pregate 1',
        '### 판정', '- 등급: T1 · 판정자: 1 · 보안: 불필요', '### 라운드 상한', '- r3/r5', '',
        contractDocumentBlock({ contract: 'goal-contract@1', sim: { device: 'fleet', status: 'exists' },
          core: [{ id: 'C1', claim: 'A goal can be asked again after no start', security4: 'none', proof: { kind: 'sim', ref: 'fleet/ASK-AGAIN-AFTER-NO-START', status: 'exists' } }],
          edges: [{ id: 'E1', case: 'A goal has already run', expect: 'fixed', proof: { kind: 'sim', ref: 'fleet/ASK-AGAIN-AFTER-NO-START', status: 'exists' } }],
          universe: [{ id: 'U1', universe: 'test', event: 'Ask a goal again through the fleet door', proof: { kind: 'sim', ref: 'fleet/ASK-AGAIN-AFTER-NO-START', status: 'exists' } }] }), ''].join('\n');
      writeFileSync(path, body);
      const request = launchRequestId(body), mine = () => Object.values(read().goals).filter(g => g.requestId === request);
      assert.equal(await ask(path), 0, `${name}: the first ask`); assert.equal(mine().length, 1, `${name}: one goal that names its request`);
      const id = mine()[0]!.id;
      return { path, request, mine, id, last: () => door.rows(request).at(-1)!,
        set: (row: Partial<Goal>, batches: Record<string, unknown> = {}) => { const l = read(); Object.assign(l.goals[id]!, row); Object.assign(l.batches, batches); writeFileSync(file, JSON.stringify(l)); } };
    };
    try {
      writeFileSync(file, JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
      // C1 it ended and no body ever took it, one server having turned it away: asked again it is a second goal, and the ledger says why
      const none = await asked('none'); none.set({ status: 'failed' }, { b0: { id: 'b0', host: 'h', goals: [none.id], state: 'refused' } });
      assert.equal(await ask(none.path), 0); assert.equal(none.mine().length, 2); assert.equal(door.rows(none.request).filter(r => r.event === 'reopened-no-start').length, 1);
      assert.deepEqual(door.rows(none.request).filter(r => r.event === 'refused-duplicate'), [], 'a goal that was taken is not written down as refused');
      // C2 that second goal waits now, so a third ask is refused
      assert.equal(await ask(none.path), 3); assert.equal(none.mine().length, 2); assert.match(none.last().reason ?? '', /waits, ran or has a pull request/u);
      // C3 a body took it: refused, also when the goal's own mark of that body is gone and only the batch still tells it
      const states: [string, Partial<Goal>, boolean][] = [['ran', { status: 'failed' }, true], ['mark', { status: 'failed', batch: 'b9' }, false], ['tried', { status: 'failed', attempts: 1 }, false],
        ['pull', { status: 'failed', pr: 7 }, false], ['running', { status: 'placed' }, true], ['done', { status: 'done' }, false]];
      for (const [name, row, batch] of states) {
        const g = await asked(name); g.set(row, batch ? { [`b-${name}`]: { id: `b-${name}`, host: 'h', goals: [g.id], state: 'harvested' } } : {});
        assert.equal(await ask(g.path), 3, name); assert.equal(g.mine().length, 1, name); assert.match(g.last().reason ?? '', /waits, ran or has a pull request/u, name);
      }
      // E1 an unreadable ledger is refused; a missing row is retried once, never indefinitely.
      const lost = await asked('lost'); lost.set({ status: 'failed' }); const whole = readFileSync(file, 'utf8');
      writeFileSync(file, '{"goals":'); assert.equal(await ask(lost.path), 3); assert.match(lost.last().reason ?? '', /fleet ledger unreadable/u); writeFileSync(file, whole);
      const l = read(); delete l.goals[lost.id]; writeFileSync(file, JSON.stringify(l));
      assert.equal(await ask(lost.path), 0); assert.equal(lost.mine().length, 1);
      assert.equal(lost.last().reason, 'no fleet rows for request; retrying the accepted request');
      const afterRetry = read(); delete afterRetry.goals[lost.mine()[0]!.id]; writeFileSync(file, JSON.stringify(afterRetry));
      assert.equal(await ask(lost.path), 3); assert.match(lost.last().reason ?? '', /the missing-row retry was already requested/u);
      // E2 two ask again at the same moment: one goal, not two
      const two = await asked('two'); two.set({ status: 'failed' }); await Promise.all([ask(two.path), ask(two.path)]); assert.equal(two.mine().length, 2);
      // U1 --force-gate is taken for the fleet as it is elsewhere, and is written down
      const forced = await asked('forced'); forced.set({ status: 'failed', attempts: 1 }); assert.equal(await ask(forced.path), 3);
      assert.equal(await ask(forced.path, '--force-gate'), 0); assert.equal(forced.mine().length, 2); assert.equal(door.rows(forced.request).filter(r => r.event === 'forced-duplicate').length >= 1, true);
      ctx.recorder.event('asked-again', { goals: Object.keys(read().goals).length });
      return { ok: true };
    } finally {
      plan.mockRestore(); resetElanousConfigDir(); process.exitCode = code ?? 0;
      if (mode === undefined) delete process.env.ELANOUS_LAUNCH_DOOR_MODE; else process.env.ELANOUS_LAUNCH_DOOR_MODE = mode;
    }
  },
}];
