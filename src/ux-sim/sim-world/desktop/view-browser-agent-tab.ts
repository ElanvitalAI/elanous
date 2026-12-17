// VIEW-BROWSER-AGENT-TAB A5 — the four spec scenes of #43725 (TAB · STALL · VIEWS · RESTART), now over the REAL
// BrowserSessionActor (main since A1 #47473) instead of #43725's synthetic producer: real ordered events with replay, the
// real control inbox, the real world ledger and the real stall supervisor (synthetic clock). The worker outlives every view;
// views come and go. No shadow mode.
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { BrowserSessionActor, type BrowserActorEvent } from '../../../browser-shared/browser-session-actor.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

interface Session {
  actor: BrowserSessionActor;
  clock: { now: number };
  /** A view attached to the actor: what it has received, and its detach. */
  watch(after?: number): { frames: BrowserActorEvent[]; detach: () => void };
  rows(): string[];
  handoffs: number[];
  commands: string[];
}

function scene(suffix: string, title: string, exercise: (s: Session, check: (name: string, actual: unknown, expected: unknown) => void) => void): SimWorldScenario {
  return {
    id: `VIEW-BROWSER-AGENT-TAB-${suffix}`,
    title,
    async run(ctx: SimWorldScenarioContext) {
      const failures: string[] = [];
      const check = (name: string, actual: unknown, expected: unknown) => {
        ctx.recorder.event('browser-view.check', { name, actual, expected });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
      };
      const previous = getElanousConfigDirOverride();
      const previousSource = getElanousConfigDirOverrideSource();
      setElanousConfigDir(ctx.universeRoot);
      const clock = { now: 1_700_000_000_000 + (ctx.seed ?? 0) * 1000 };
      const handoffs: number[] = [];
      const commands: string[] = [];
      const actor = new BrowserSessionActor({
        automatic: false, inbox: { explicitInboxDir: join(ctx.universeRoot, 'browser-inbox') }, now: () => clock.now,
        command: (c) => { commands.push(c); }, handoff: () => { handoffs.push(clock.now); },
      });
      const session: Session = {
        actor, clock, handoffs, commands,
        watch(after = 0) {
          const frames: BrowserActorEvent[] = [];
          const detach = actor.subscribe((event) => frames.push(event), after);
          return { frames, detach };
        },
        rows: () => foldWorld(readResourceLedger(resourceLedgerPath()), new Date()).actors.filter((a) => a.id === actor.id).map((a) => a.declaredState),
      };
      try {
        check('one live world row for the session', session.rows(), ['live']);
        exercise(session, check);
        actor.end('ended');
        check('after the session ends its one row is off', session.rows(), ['off']);
      } finally {
        actor.end();
        if (previous === undefined) resetElanousConfigDir();
        else setElanousConfigDir(previous, previousSource);
      }
      return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('TAB', 'Closing the tab detaches its view while browser work continues', (s, check) => {
    const tab = s.watch();
    const observer = s.watch();
    s.actor.publish('step', 'Open page');
    tab.detach();
    s.actor.publish('cursor', 'Next link');
    s.actor.publish('step', 'Follow link');
    const reopened = s.watch();
    s.actor.publish('step', 'Read page');
    check('the closed tab receives no further events', tab.frames.map((f) => f.seq), [1]);
    check('the observer sees the work throughout', observer.frames.map((f) => f.seq), [1, 2, 3, 4]);
    check('the reopened tab replays, then watches live', reopened.frames.map((f) => f.detail), ['Open page', 'Next link', 'Follow link', 'Read page']);
    check('the same row stayed live', s.rows(), ['live']);
  }),

  scene('STALL', 'The supervisor catches a stalled browser actor, stops it once through the inbox and hands the tab over', (s, check) => {
    const observer = s.watch();
    s.actor.publish('step', 'Open page');
    s.clock.now += s.actor.stallMs - 1;
    check('a healthy session is not stopped', s.actor.supervise(), false);
    s.clock.now += 1;
    s.actor.waitForConsent('card-1');
    s.clock.now += s.actor.stallMs;
    check('waiting for the person is not a stall', s.actor.supervise(), false);
    s.actor.enqueueConsentAnswer('card-1');
    s.actor.drainInbox();
    s.actor.publish('step', 'Continue browsing');
    s.clock.now += s.actor.stallMs;
    check('a real stall queues one stop', [s.actor.supervise(), s.actor.supervise()], [true, false]);
    check('the row stays live until the stop is delivered', s.rows(), ['live']);
    s.actor.drainInbox();
    s.actor.drainInbox();
    check('a late step after the stop is dropped', s.actor.publish('step', 'Late step'), false);
    check('the worker stopped once through the inbox', observer.frames.map((f) => f.kind),
      ['step', 'waiting-for-consent', 'consent-resolved', 'step', 'stopped']);
    check('the stop command ran once and the person got the tab once', [s.commands, s.handoffs.length], [['stop'], 1]);
    check('the stop released the row', s.rows(), ['off']);
  }),

  scene('VIEWS', 'The chat thumbnail and the live card consume the same ordered stream', (s, check) => {
    const thumbnail = s.watch();
    s.actor.publish('step', 'Open page');
    const liveCard = s.watch();
    s.actor.publish('cursor', 'Next link');
    s.actor.waitForConsent('card-v');
    s.actor.publish('error', 'Session failed');
    check('the thumbnail receives every event kind in order', thumbnail.frames.map((f) => [f.seq, f.kind]),
      [[1, 'step'], [2, 'cursor'], [3, 'waiting-for-consent'], [4, 'error']]);
    check('the late card catches up to the same events', liveCard.frames, thumbnail.frames);
  }),

  scene('RESTART', 'A restarted app resumes watching after its last seen sequence, exactly once', (s, check) => {
    const app = s.watch();
    s.actor.publish('step', 'Open page');
    app.detach();
    s.actor.publish('step', 'While the app is down');
    const restarted = s.watch(app.frames.at(-1)?.seq ?? 0);
    s.actor.publish('cursor', 'After reconnecting');
    check('the old app stopped receiving events', app.frames.map((f) => f.seq), [1]);
    check('the new app catches up, then sees live progress exactly once', restarted.frames.map((f) => [f.seq, f.detail]),
      [[2, 'While the app is down'], [3, 'After reconnecting']]);
    check('the app restart kept the session row live', s.rows(), ['live']);
  }),
];
