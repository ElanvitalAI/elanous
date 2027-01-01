import assert from 'node:assert/strict';
import { runBothHands } from '../../../rtcu/multi-os/both-hands.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-PERSON-TAKES-THE-MAC',
  title: 'A person uses the Mac while Windows continues and the Mac resumes safely',
  async run(ctx) {
    let clock = 0;
    let personActive = true;
    let front = 'job-window';
    let windowsDone = false;
    let macInputs = 0;
    let macInputAt = -1;
    const cards: string[] = [];
    const primary = await runBothHands([{ id: 'windows', hand: 'windows' }, { id: 'mac', hand: 'mac' }], {
      signal: new AbortController().signal,
      now: () => clock,
      windows: async () => { windowsDone = true; return Buffer.from('Windows result'); },
      mac: async () => {
        macInputs++;
        macInputAt = clock;
        return Buffer.from('Mac result');
      },
      macWatch: { personActive: () => personActive, front: () => front },
      macYield: {
        quietMs: 5_000,
        maxWaitMs: 120_000,
        wait: async ms => { clock += ms; if (clock >= 60_000) personActive = false; },
        focusWindow: expected => expected === front,
        onCard: card => { cards.push(card.message); },
      },
    });
    ctx.recorder.event('winmac.person-takes-mac', {
      seed: ctx.seed,
      windows: primary[0]?.status,
      mac: primary[1]?.status,
      macInputs,
      macInputAt,
      cards,
    });
    if (!windowsDone || primary[0]?.status !== 'done') {
      return simWorldFailure(`Expected Windows to finish while the person typed for one minute; observed done=${windowsDone}, status=${primary[0]?.status}`, 'C2 windows');
    }
    if (macInputs !== 1 || macInputAt < 60_000 || primary[1]?.status !== 'done') {
      return simWorldFailure(`Expected one Mac input after 60000ms and a done Mac row; observed inputs=${macInputs}, inputAt=${macInputAt}, status=${primary[1]?.status}`, 'C1/C2 Mac resume');
    }
    if (!cards.includes('Mac waits for you, Windows goes on')) {
      return simWorldFailure(`Expected the waiting card «Mac waits for you, Windows goes on»; observed ${JSON.stringify(cards)}`, 'C1 waiting card');
    }

    personActive = true;
    front = 'job-window';
    let changedInputs = 0;
    const changed = await runBothHands([{ id: 'windows', hand: 'windows' }, { id: 'mac', hand: 'mac' }], {
      signal: new AbortController().signal,
      now: () => 0,
      windows: async () => Buffer.from('Windows result kept'),
      mac: async () => { changedInputs++; return Buffer.from('unexpected Mac result'); },
      macWatch: { personActive: () => personActive, front: () => front },
      macYield: { quietMs: 5, maxWaitMs: 10, wait: async () => { personActive = false; front = 'person-window'; } },
    });
    if (changed[0]?.status !== 'done' || changed[1]?.status !== 'blocked' || changedInputs !== 0) {
      return simWorldFailure(`Expected closed job window to keep Windows done and send no Mac input; observed ${JSON.stringify(changed)}, inputs=${changedInputs}`, 'E1 closed window');
    }

    personActive = true;
    front = 'job-window';
    let longInputs = 0;
    const longWait = await runBothHands([{ id: 'windows', hand: 'windows' }, { id: 'mac', hand: 'mac' }], {
      signal: new AbortController().signal,
      now: () => 0,
      windows: async () => Buffer.from('Windows result kept'),
      mac: async () => { longInputs++; return Buffer.from('unexpected Mac result'); },
      macWatch: { personActive: () => personActive, front: () => front },
      macYield: { quietMs: 5, maxWaitMs: 10, wait: async () => {} },
    });
    if (longWait[0]?.status !== 'done' || longWait[1]?.status !== 'blocked' || longInputs !== 0) {
      return simWorldFailure(`Expected activity beyond the longest wait to offer Mac later and keep Windows done; observed ${JSON.stringify(longWait)}, inputs=${longInputs}`, 'E2 longest wait');
    }

    assert.equal(primary[1]?.why, 'Completed');
    return { ok: true };
  },
}];
