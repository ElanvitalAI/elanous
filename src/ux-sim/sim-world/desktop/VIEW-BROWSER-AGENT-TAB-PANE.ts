// VIEW-BROWSER-AGENT-TAB A2 — the REAL BrowserPane (fake Electron devices) drives a world actor for its agent space.
// Done-when: the agent's first action registers one live browser actor; the person's Take over and Done → takeover are
// mirrored into it from BrowserSpaces (one source of turn state); while a sign-in consent dialog is open a new agent
// action is refused and settles when answered; a Stop from the out-of-process control inbox stops the space, ends the
// actor and turns its ledger row off; the next agent action starts a fresh actor; a Stop pressed in the pane's own
// toolbar ends that actor too (mirrored from BrowserSpaces). No shadow mode.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { liveSessionActor } from '../../../../apps/desktop/src/browser-pane-actor.js';
import { BrowserActionError } from '../../../browser-shared/browser-agent-actions.js';
import type { BrowserEventKind } from '../../../browser-shared/browser-session-actor.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';
import { rig, toolbarOf } from './fake-desktop-browser.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VIEW-BROWSER-AGENT-TAB-PANE',
  title: 'The browser pane drives a world actor: registered on first action, mirrors Take over and Done, gates on consent, stops from the inbox',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('browser-pane-actor.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const previous = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot);
    const home = join(ctx.universeRoot, 'home');
    mkdirSync(home, { recursive: true });
    const r = rig(home);
    const toolbar = (target: string) => toolbarOf(r).webContents.emit('will-navigate', { preventDefault() {} }, `elanous-browser://${target}`);
    const browserRows = () => foldWorld(readResourceLedger(resourceLedgerPath()), new Date()).actors
      .filter((a) => a.id.startsWith('run:browser-')).map((a) => [a.id, a.declaredState] as const);
    const refusal = async (run: Promise<unknown>) => { try { await run; return 'ran'; } catch (e) { return e instanceof BrowserActionError ? e.code : String(e); } };
    try {
      check('no actor before the agent acts', browserRows().length, 0);
      r.pane.show(false);
      await r.pane.agentAction('open', { url: `https://site${ctx.seed}.example/` });
      const actor = liveSessionActor(r.pane, 'agent');
      const kinds: BrowserEventKind[] = [];
      actor?.subscribe((event) => kinds.push(event.kind));
      check('the first action registers one live actor', browserRows().map(([, state]) => state), ['live']);
      check('the open was one step, then idle when it finished', kinds, ['step', 'idle']);
      // #47518 r1 edge ①: a finished action leaves the actor idle — a quiet agent is not a stalled one.
      check('after the action finished the stall supervisor has nothing to stop', actor?.supervise(), false);

      // E1 · the person takes over from the toolbar → mirrored; Done + takeover → mirrored back.
      toolbar('takeover');
      check('Take over is mirrored', kinds.at(-1), 'handed-to-person');
      check('the agent is refused while it is the person\'s turn', await refusal(r.pane.agentAction('snapshot', {})), 'handed-off');
      toolbar('done');
      await r.pane.agentAction('takeover', {});
      check('Done + takeover is mirrored (then idle when the call returns)', kinds.slice(-2), ['continued', 'idle']);
      await r.pane.agentAction('snapshot', {});
      check('the agent acts again (a step, then idle)', kinds.slice(-2), ['step', 'idle']);

      // E2 · a sign-in consent dialog is open (the same wrap fillCredential uses): a new action is refused, then admitted.
      const settle = actor?.beginDialogConsent();
      check('an action during the consent dialog is refused', await refusal(r.pane.agentAction('snapshot', {})), 'refused');
      settle?.();
      check('after the answer the agent acts', await refusal(r.pane.agentAction('snapshot', {})), 'ran');

      // E3 · Stop from the control inbox (phone · chat): the space stops, the actor ends, its ledger row turns off.
      actor?.enqueue('stop');
      actor?.drainInbox();
      check('the inbox Stop stopped the space', r.pane['spaces'].get('agent').mode, 'idle');
      check('the actor ended', [actor?.active, liveSessionActor(r.pane, 'agent')], [false, undefined]);
      check('its ledger row is off', browserRows().map(([, state]) => state), ['off']);

      // C2 · the next agent action is a fresh session: a new live actor, the old row stays off.
      await r.pane.agentAction('takeover', {});
      await r.pane.agentAction('open', { url: `https://again${ctx.seed}.example/` });
      check('a fresh actor for the next session', browserRows().map(([, state]) => state).sort(), ['live', 'off']);

      // E4 · Stop pressed in the pane's own toolbar (not the inbox): BrowserSpaces stops the space, the mirror ends the actor.
      const fresh = liveSessionActor(r.pane, 'agent');
      check('the fresh session is driving', [fresh !== undefined, r.pane['spaces'].get('agent').mode], [true, 'agent']);
      toolbar('stopagent?space=agent');
      check('a toolbar Stop ends the actor through the mirror', [fresh?.active, liveSessionActor(r.pane, 'agent')], [false, undefined]);
      check('both ledger rows are off', browserRows().map(([, state]) => state), ['off', 'off']);
    } finally {
      for (const space of ['agent'] as const) liveSessionActor(r.pane, space)?.end();
      if (previous === undefined) resetElanousConfigDir();
      else setElanousConfigDir(previous, previousSource);
    }
    ctx.recorder.event('browser-pane-actor.result', { failures });
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
