import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { registerHomeCommands } from '../cli/home-cli.js';
import { addTelevision, turnOnTelevisions, type TvOutside } from './tv.js';

test('home exposes television add and on commands', () => {
  const program = new Command();
  registerHomeCommands(program);
  const home = program.commands.find(command => command.name() === 'home');
  const tv = home?.commands.find(command => command.name() === 'tv');
  expect(tv?.commands.map(command => command.name())).toEqual(expect.arrayContaining(['add', 'on']));
});

test('default television commands fail explicitly without device support', async () => {
  for (const args of [['on'], ['add', 'wall', '--address', '192.168.1.2']]) {
    const program = new Command();
    registerHomeCommands(program);
    await expect(program.parseAsync(['home', 'tv', ...args], { from: 'user' })).rejects.toThrow('Television device support is not available.');
  }
});

const macs = ['aa:bb:cc:dd:ee:01', 'aa:bb:cc:dd:ee:02', 'aa:bb:cc:dd:ee:03'];
function fixture() {
  const data = new Map<string, string>();
  const secrets = { async get(id: string) { return data.get(id); }, async set(id: string, value: string) { data.set(id, value); } };
  let pairing = 0;
  const outside: TvOutside = {
    async pair() { const n = pairing++; return { approved: true, mac: macs[n]!, brand: n === 0 ? 'lg' : 'samsung', key: `private-key-${n}` }; },
    async wake() {}, async find() { return undefined; }, async open() {}, async atDoor() {},
  };
  return { data, secrets, outside };
}

test('television commands coexist with main shortcut guest support', () => {
  const program = new Command();
  registerHomeCommands(program, undefined, {}, 'darwin', fixture());
  const home = program.commands.find(command => command.name() === 'home');
  const tv = home?.commands.find(command => command.name() === 'tv');
  const shortcut = home?.commands.find(command => command.name() === 'shortcut');
  expect(tv?.commands.map(command => command.name())).toEqual(['add', 'on']);
  expect(shortcut?.commands.find(command => command.name() === 'allow')?.options.some(option => option.long === '--guests')).toBe(true);
});

test('pairing requires approval and separates keys from the television list', async () => {
  const f = fixture();
  await addTelevision('wall', '192.168.1.2', f);
  expect(f.data.get('home.tv.list')).not.toContain('private-key-0');
  expect(f.data.get('home.tv.key.aabbccddee01')).toBe('private-key-0');
  const denied = { ...f.outside, async pair() { return { approved: false, mac: macs[1]!, brand: 'lg' as const, key: 'not-saved' }; } };
  await expect(addTelevision('other', '192.168.1.3', { ...f, outside: denied })).rejects.toThrow('not approved');
  expect([...f.data.values()].join()).not.toContain('not-saved');
});

test('pairing errors never expose television keys', async () => {
  const f = fixture();
  for (const pair of [
    async () => { throw new Error('private-key-from-tv'); },
    () => { throw new Error('private-key-from-tv'); },
  ]) {
    const outside: TvOutside = { ...f.outside, pair };
    let message = '';
    try { await addTelevision('wall', '192.168.1.2', { ...f, outside }); }
    catch (error) { message = String(error); }
    expect(message).toContain('pairing');
    expect(message).not.toContain('private-key-from-tv');
  }
});

test('transient errors are retried until the page reaches the door', async () => {
  const f = fixture();
  await addTelevision('wall', '192.168.1.2', f);
  let attempts = 0;
  const outside: TvOutside = { ...f.outside, async wake() { if (++attempts < 3) throw new Error('still asleep'); } }; // not-policy: two transient failures
  expect(await turnOnTelevisions({ ...f, outside, deadlineMs: 100, retryMs: 2 })).toEqual([{ name: 'wall', status: 'on' }]); // not-policy: short unit-test timing
  expect(attempts).toBe(3); // not-policy: two failures and a successful attempt
});

test('an immediate wake error is reported only at the deadline', async () => {
  const f = fixture();
  await addTelevision('wall', '192.168.1.2', f);
  let attempts = 0;
  const outside: TvOutside = { ...f.outside, async wake() { attempts++; throw new Error('offline'); } };
  expect(await turnOnTelevisions({ ...f, outside, deadlineMs: 35, retryMs: 5 })).toEqual([{ name: 'wall', status: 'unavailable' }]); // not-policy: short unit-test timing
  expect(attempts).toBeGreaterThan(1); // not-policy: more than one attempt before the deadline
});

test('a late wake cannot open a page after the deadline', async () => {
  const f = fixture();
  await addTelevision('wall', '192.168.1.2', f);
  let finish!: () => void, opened = false;
  const outside: TvOutside = { ...f.outside, wake: () => new Promise<void>((resolve) => { finish = resolve; }), async open() { opened = true; } };
  expect(await turnOnTelevisions({ ...f, outside, deadlineMs: 5 })).toEqual([{ name: 'wall', status: 'unavailable' }]); // not-policy: short deadline for a unit test. // wait-reason: wait for the deadline before releasing the late wake
  finish();
  await Bun.sleep(5); // wait-reason: allow late wake continuation to run
  expect(opened).toBe(false);
});

test('all televisions wake together; success waits for the door and a timeout names the failure', async () => {
  const f = fixture();
  for (let n = 0; n < 3; n++) await addTelevision(`wall${n}`, `192.168.1.${n + 2}`, f); // not-policy: three televisions in the requested scene
  const wake: string[] = [], open: string[] = [];
  const outside: TvOutside = { ...f.outside,
    async wake(mac) { wake.push(mac); },
    async find(mac) { return mac === macs[0] ? '192.168.1.99' : undefined; },
    async open(tv) { open.push(tv.address); },
    async atDoor(tv) { if (tv.mac === macs[2]) await new Promise<void>(() => {}); },
  };
  const results = await turnOnTelevisions({ ...f, outside, deadlineMs: 25 }); // not-policy: short test deadline. // wait-reason: exercise a bounded nonresponse without waiting one minute
  expect(wake).toEqual(macs);
  expect(open).toContain('192.168.1.99');
  expect(results).toEqual([{ name: 'wall0', status: 'on' }, { name: 'wall1', status: 'on' }, { name: 'wall2', status: 'unavailable' }]);
});
