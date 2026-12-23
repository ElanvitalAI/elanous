import { expect, test } from 'bun:test';
import { openThere } from './open-there';

const file = { path: '/input', sha256: 'abc', bytes: 3 };
function fake(off: boolean | null = true, back = true) {
  const calls: string[] = [];
  return { calls, ports: {
    guest: 'guest',
    cutNetwork: async () => { calls.push('cut'); },
    networkOff: async () => { calls.push('check'); return off; },
    copyIn: async () => { calls.push('copy'); },
    read: async () => { calls.push('read'); return { text: 'hello', pngBase64: 'iVBORw0KGgo=' }; },
    back: async () => { calls.push('back'); return back; },
  } };
}
test('reads only after network verification and returns to snapshot', async () => {
  const f = fake();
  expect(await openThere(file, f.ports)).toEqual({ status: 'read', text: 'hello', picture: 'iVBORw0KGgo=', why: 'Here is what it shows. Text from the file.', guestBack: true });
  expect(f.calls).toEqual(['cut', 'check', 'copy', 'read', 'back']);
});
test('on or unknown network never receives the file', async () => {
  for (const off of [false, null]) {
    const f = fake(off);
    expect(await openThere(file, f.ports)).toEqual({ status: 'not-opened', text: '', picture: null, why: 'The guest network could not be confirmed off.', guestBack: true });
    expect(f.calls).toEqual(['cut', 'check', 'back']);
  }
});
test('failed reset withholds output and requires a human', async () => {
  const f = fake(true, false);
  expect(await openThere(file, f.ports)).toEqual({ status: 'needs-human', text: '', picture: null, why: 'The guest did not return to its snapshot. Do not use it again.', guestBack: false });
});
test('bounds text and rejects non-PNG output', async () => {
  const f = fake();
  f.ports.read = async () => ({ text: 'x'.repeat(20001), pngBase64: 'iVBORw0KGgo=' });
  expect((await openThere(file, f.ports)).text.length).toBe(20000);
  f.ports.read = async () => ({ text: 'x', pngBase64: 'YWJj' });
  expect(await openThere(file, f.ports)).toEqual({ status: 'needs-human', text: '', picture: null, why: 'The guest could not read the file.', guestBack: true });
});
