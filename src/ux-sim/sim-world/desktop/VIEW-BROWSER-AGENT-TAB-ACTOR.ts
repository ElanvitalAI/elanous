// VIEW-BROWSER-AGENT-TAB A1 — the browser agent session is a world actor. Done-when: the REAL BrowserSessionActor (real
// control inbox · real world ledger · synthetic clock) orders every event and replays it to a late viewer; Take over and
// consent hold all progress until Continue / the matching card answer; a stalled session is stopped, its ledger row turns
// off, and the person gets the tab exactly once. No shadow mode.
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { BrowserSessionActor, type BrowserCommand } from '../../../browser-shared/browser-session-actor.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VIEW-BROWSER-AGENT-TAB-ACTOR',
  title: 'Browser agent session as a world actor: ordered replay, Take over and consent hold progress, a stall hands the tab over once',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('browser-actor.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const previous = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot);
    const clock = { now: 1_700_000_000_000 + ctx.seed * 1000 };
    const commands: BrowserCommand[] = [];
    const handoffs: number[] = [];
    const actor = new BrowserSessionActor({
      automatic: false, inbox: { explicitInboxDir: join(ctx.universeRoot, 'browser-inbox') }, now: () => clock.now,
      command: (c) => { commands.push(c); }, handoff: () => { handoffs.push(clock.now); },
    });
    const row = () => foldWorld(readResourceLedger(resourceLedgerPath()), new Date()).actors.find((a) => a.id === actor.id)?.declaredState;
    try {
      check('the session is a live world actor', row(), 'live');

      // C1 · steps are ordered; a viewer that reconnects after seq 1 gets exactly what it missed.
      const steps = 2 + (ctx.seed % 3);
      for (let i = 1; i <= steps; i++) actor.publish('step', `step ${i}`);
      const replay: number[] = [];
      const unsubscribe = actor.subscribe((event) => replay.push(event.seq), 1);
      unsubscribe();
      check('a late viewer replays from its last seq', replay, Array.from({ length: steps - 1 }, (_, i) => i + 2));

      // E1 · Take over holds every step until Continue.
      let adapted = 0;
      actor.enqueue('hand-to-person');
      actor.drainInbox();
      check('a step while the person holds the tab is refused', actor.publish('step', 'leak', () => { adapted += 1; }), false);
      actor.enqueue('continue');
      actor.drainInbox();
      check('Continue gives the agent the tab back', actor.publish('step', 'resumed'), true);

      // E2 · a consent card holds steps and cursor; an unrelated or repeated answer does not release it.
      actor.waitForConsent(`card-${ctx.seed}`);
      actor.enqueueConsentAnswer('card-someone-else');
      actor.enqueue('continue');
      actor.drainInbox();
      check('progress during consent leaks nothing', [actor.publish('step', 'leak', () => { adapted += 1; }), actor.publish('cursor', 'leak', () => { adapted += 1; }), adapted], [false, false, 0]);
      actor.enqueueConsentAnswer(`card-${ctx.seed}`);
      actor.enqueueConsentAnswer(`card-${ctx.seed}`);
      actor.drainInbox();
      check('the matching answer releases it once', actor.publish('cursor', 'moved'), true);

      // E3 · a stall: nothing for the policy window → stop queued → session ended → ledger row off → one handoff.
      clock.now += actor.stallMs - 1;
      check('one ms before the window nothing happens', actor.supervise(), false);
      clock.now += 1;
      check('at the window a stop is queued', actor.supervise(), true);
      check('a second look does not queue another', actor.supervise(), false);
      actor.drainInbox();
      check('the stop reached the browser once', commands.filter((c) => c === 'stop').length, 1);
      check('the ledger row is off', row(), 'off');
      check('the person got the tab exactly once', handoffs.length, 1);
      check('an ended session refuses events', actor.publish('step', 'late'), false);
    } finally {
      actor.end();
      if (previous === undefined) resetElanousConfigDir();
      else setElanousConfigDir(previous, previousSource);
    }
    ctx.recorder.event('browser-actor.result', { failures });
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
