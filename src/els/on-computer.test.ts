import { expect, test } from 'bun:test';
import { elsOnComputer, TERMINAL_BACK, type OnComputerPorts } from './on-computer.js';

/** `screens` and `probes` are played in turn; a screen was entered unless it says so. */
function world(screens: readonly { code: number; entered?: boolean }[], probes: readonly { code: number; said?: string }[] = []) {
  let screen = 0, probe = 0, held = 0, said = '';
  const calls: string[] = [];
  const ports: OnComputerPorts = {
    screen: async (args) => { expect(held).toBe(0); calls.push(`screen ${args.join(' ')}`); return { entered: true, ...screens[screen++]! }; },
    probe: async (args) => { expect(held).toBe(1); calls.push(`probe ${args.join(' ')}`); return { said: '', ...probes[probe++]! }; },
    hold: () => { held++; return () => { held--; }; },
    say: (text) => { said += text; }, sleep: async () => undefined,
  };
  return { ports, calls, said: () => said, held: () => held };
}

test('a line that falls brings the same screen back, and the keys never reach this computer', async () => {
  const w = world([{ code: 255 }, { code: 0 }], [{ code: 255, said: 'timed out' }, { code: 255, said: 'timed out' }, { code: 0 }]);
  expect(await elsOnComputer('mini', w.ports)).toBe(0);
  expect(w.calls.map((call) => call.split(' ')[0])).toEqual(['screen', 'probe', 'probe', 'probe', 'screen']);
  expect(w.calls[4]).toBe(w.calls[0]!);
  expect(w.said().startsWith(TERMINAL_BACK)).toBe(true);
  expect(w.said()).toContain('Its sessions go on there');
  expect(w.held()).toBe(0);
});

test('leaving els ends it, whatever its code', async () => {
  for (const code of [0, 1, 130]) { const w = world([{ code }]); expect(await elsOnComputer('mini', w.ports)).toBe(code); expect(w.said()).toBe(''); }
});

test('a computer that was never entered is not called lost: ssh said why', async () => {
  const w = world([{ code: 255, entered: false }]);
  expect(await elsOnComputer('nowhere', w.ports)).toBe(255);
  expect(w.calls.length).toBe(1);
});

test('a server that wants a password gets the person, another computer under the name stops it', async () => {
  const asks = world([{ code: 255 }, { code: 0 }], [{ code: 255, said: 'me@mini: Permission denied (publickey,password).' }]);
  expect(await elsOnComputer('me@mini', asks.ports)).toBe(0);
  const changed = world([{ code: 255 }], [{ code: 255, said: 'WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!' }]);
  expect(await elsOnComputer('mini', changed.ports)).toBe(255);
  expect(changed.said()).toContain('HAS CHANGED');
  expect(changed.said().trimEnd().endsWith('What you type now goes to this computer.')).toBe(true);
  expect(changed.held()).toBe(0);
});

test('a name that is an option is never given to ssh', async () => {
  const w = world([]);
  expect(await elsOnComputer('-oProxyCommand=x', w.ports, true)).toBe(2);
  expect(w.calls).toEqual([]);
});
