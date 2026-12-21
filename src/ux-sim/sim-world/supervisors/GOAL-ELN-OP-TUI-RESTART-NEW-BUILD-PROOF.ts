import { isDeepStrictEqual } from 'node:util';
import { TYPING_QUIET_MS } from '../../../seat/inplace-update.js';
import { launchArgv } from '../../../seat/seat-launcher.js';
import { restoreSeatCarry, seatInPlaceTick, type SeatInPlacePorts } from '../../../tui/seat-inplace-wire.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ELN-OP-TUI-RESTART-NEW-BUILD-PROOF',
  title: 'DIRECTOR drains the person queue before switching and restores only in the resumed session',
  async run(ctx) {
    const queue = [
      { kind: 'user', text: 'check the train' },
      { kind: 'notice', text: 'installed', source: 'rail' },
    ];
    const leaves: string[] = [];
    const delivered: string[] = [];
    let draft = 'follow up';
    const ports: SeatInPlacePorts = {
      seat: 'DIRECTOR', sessionId: () => 'conversation', carryRoot: ctx.universeRoot, installRoot: ctx.universeRoot,
      runningCommit: 'old', installedCommit: () => 'new', busy: () => false, capsulesActive: () => false,
      now: () => TYPING_QUIET_MS, lastHumanKeyAt: () => 0, draft: () => draft, setDraft: text => { draft = text; },
      queueItems: () => queue, enqueuePerson: text => delivered.push(text),
      enqueueNotice: (text, source) => delivered.push(source + ':' + text),
      provider: () => undefined, durableFiles: () => ({}), releaseWindow: () => null, probe: () => true,
      leave: id => leaves.push(id), card: body => delivered.push(body), log() {},
    };
    const memo = { failed: new Set<string>(), probeFailures: new Map<string, number>(), leaving: false };
    const pending = seatInPlaceTick(ports, memo);
    const premature = [...leaves];
    queue.shift(); // the turn answering the queued line completed
    const idle = seatInPlaceTick(ports, memo);
    const argv = launchArgv(['--resume', 'previous'], leaves.at(-1) ?? null);

    // The replacement TUI starts empty. A boot without a session must not consume another conversation's carry.
    draft = '';
    queue.length = 0;
    const boot = { ...ports, runningCommit: 'new', sessionId: () => argv.at(-1) ?? null };
    const unbound = restoreSeatCarry({ ...boot, sessionId: () => null }).restored;
    const resumed = restoreSeatCarry(boot).restored;
    const replay = restoreSeatCarry(boot).restored;
    const seen = { pending, premature, idle, leaves, argv, unbound, resumed, replay, draft, delivered };
    ctx.recorder.event('director-resume', seen);
    const expected = {
      pending: { action: 'wait', reason: 'queued-person-line' }, premature: [],
      idle: { action: 'go', toCommit: 'new' }, leaves: ['conversation'], argv: ['--resume', 'conversation'],
      unbound: false, resumed: true, replay: false, draft: 'follow up', delivered: ['rail:installed'],
    };
    return isDeepStrictEqual(seen, expected) ? { ok: true }
      : simWorldFailure(JSON.stringify({ seen, expected }), 'DIRECTOR resume');
  },
}];
