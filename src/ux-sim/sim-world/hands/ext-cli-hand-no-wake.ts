import { join } from 'node:path';
import { startMailWakeWatcher, type MailWakeCore } from '../../../els/mail-wake-watcher.js';
import { paneStatus } from '../../../els/pane-status.js';
import { openMsgStore, readUnreadSummary } from '../../../msg/msg-store.js';
import { EXT_CLI_HAND_AGENTS } from '../../../sidetab-core/ext-cli-hand-wake.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EXT-CLI-HAND-NO-WAKE',
  title: 'External CLI hands resume after turn end with pending mail or an assignment',
  async run(ctx) {
    const ledgerPath = join(ctx.universeRoot, 'external-hand-mail.db');
    const store = openMsgStore(ledgerPath);
    const hands = EXT_CLI_HAND_AGENTS.map((runtime, index) => ({
      runtime, seat: `SIM-HAND-${index}`, pane: `pane-${index}`, state: 'idle',
      prompt: runtime === 'codex' ? '›' : '❯',
    }));
    const quiet = { ...hands[0]!, seat: 'SIM-HAND-QUIET', pane: 'pane-quiet' };
    const panes = new Map([...hands, quiet].map(hand => [hand.pane, hand]));
    const listeners = new Map<string, (data: string) => void>();
    const finishes = new Map<string, number>();
    const starts: Array<{ pane: string; at: number; requireEmpty: boolean }> = [];
    let clock = Date.parse('2026-12-07T00:00:00Z');
    let ring: (() => void) | undefined;
    let scheduled: { at: number; run: () => Promise<void> } | undefined;
    const inspect = (pane: string, kind?: string) => {
      const hand = panes.get(pane)!;
      const screen = hand.state === 'idle' ? hand.prompt : `Working (esc to interrupt)\n${hand.prompt}`;
      return paneStatus({ pane, screen, kind, alive: true, exited: false, lastOutputAt: clock, now: clock });
    };
    const core: MailWakeCore = {
      seatBindings: () => [...panes.values()].map(({ pane, seat }) => ({
        pane, seat, pid: 1, generation: 'sim-generation', start: 'sim-start',
      })),
      status: async pane => {
        return { exitCode: 0, message: JSON.stringify(inspect(pane, panes.get(pane)!.runtime)) };
      },
      onOutput(pane, cb) {
        listeners.set(pane, cb);
        return { dispose: () => { listeners.delete(pane); } };
      },
      async sendVerified(pane, line, requireEmpty) {
        const hand = panes.get(pane)!;
        const view = inspect(pane);
        if (view.state !== 'idle' || view.inputEmpty !== true || !line.trim() || !requireEmpty) {
          return { exitCode: 1, message: 'Synthetic terminal refused input' };
        }
        hand.state = 'working';
        const turn = { pane, runtime: hand.runtime, at: clock, requireEmpty };
        starts.push(turn);
        ctx.recorder.event('external-hand-turn-started', turn);
        return { exitCode: 0, message: 'els send: turn started' };
      },
      async submitExisting() {
        // This scene never stages a wake line in the synthetic terminal.
        return { exitCode: 1, message: 'Synthetic terminal has no pending wake line' };
      },
    };

    const watcher = startMailWakeWatcher(core, {
      ledgerPath, now: () => clock,
      runtimeOf: seat => [...panes.values()].find(hand => hand.seat === seat)?.runtime,
      subscribeLedger: cb => { ring = cb; return () => { ring = undefined; }; },
      scheduleCheck(run, delayMs) {
        scheduled = { at: clock + delayMs, run };
        return () => { scheduled = undefined; };
      },
    });
    const flush = async () => {
      if (!scheduled) return;
      const next = scheduled;
      scheduled = undefined;
      clock = next.at;
      await next.run();
    };
    const post = (seat: string, body: string) => {
      store.post({ from: 'SIM-DISPATCH', to: seat, body });
      ring?.();
    };
    try {
      // Each hand has already been woken once and the earlier mail is still unread.
      for (const hand of hands) post(hand.seat, 'Earlier seat mail');
      await flush();
      if (starts.length !== hands.length) {
        return { ok: false, diff: `Expected ${hands.length} initial turns, observed ${starts.length}` };
      }
      starts.length = 0;
      for (const [index, hand] of hands.entries()) {
        // DSP delivers ready work as pull mail. Keep both ordinary mail and work in the scene.
        post(hand.seat, index === 0 ? 'New seat mail' : 'READY assignment: claim via eln work next');
      }
      await flush();
      if (starts.length) return { ok: false, diff: 'An external CLI was woken while its turn was still running' };

      for (const hand of hands) {
        hand.state = 'idle';
        finishes.set(hand.pane, clock);
        ctx.recorder.event('external-hand-turn-ended', { pane: hand.pane, runtime: hand.runtime, at: clock });
        listeners.get(hand.pane)?.('prompt ready');
        await flush();
      }
      const idleWithPending = hands.filter(hand => hand.state === 'idle'
        && (readUnreadSummary(hand.seat, ledgerPath)?.count ?? 0) > 0).length;
      ctx.recorder.event('external-hand-wake-result', { idleWithPending, starts: [...starts] });
      // Return to idle with the same mail still unread and ring again to check deduplication.
      for (const hand of hands) hand.state = 'idle';
      ring?.();
      await flush();
      const limitMs = 5 * 60 * 1000; // Source: #42106 — five-minute wake bound in the cell done-when.
      const withinBound = hands.every(hand => {
        const turns = starts.filter(turn => turn.pane === hand.pane);
        const delay = (turns[0]?.at ?? Infinity) - finishes.get(hand.pane)!;
        return turns.length === 1 && delay >= 0 && delay <= limitMs;
      });
      return withinBound && idleWithPending === 0 && starts.length === hands.length && quiet.state === 'idle'
        ? { ok: true }
        : { ok: false, diff: `Expected one turn per pending hand within five minutes and zero idle pending hands. Observed ${JSON.stringify({ starts, idleWithPending })}` };
    } finally {
      watcher.stop();
      store.close();
    }
  },
}];
