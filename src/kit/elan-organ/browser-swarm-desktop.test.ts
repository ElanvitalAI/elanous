import { expect, test } from 'bun:test';
import { desktopBrowserSpaceInbox, desktopBrowserSwarmPorts } from './browser-swarm-desktop.js';

test('rejects a desktop bridge without member-space routing before opening any vendor', async () => {
  const commands: string[] = [];
  const inbox = desktopBrowserSpaceInbox(undefined, async command => {
    commands.push(command);
    return { ok: true, handoff: { mode: 'idle' } };
  });
  await expect(inbox('swarm/1', { type: 'state' })).rejects.toThrow('did not acknowledge');
  expect(commands).toEqual(['desktop_browser_state']);
});

test('uses the same member inbox for navigation and evidence, and cites the observed URL', async () => {
  const vendor = 'https://vendor.test/pricing';
  const source = 'https://vendor.test/current-pricing';
  const commands: string[] = [];
  const members = new Set<unknown>();
  const ports = desktopBrowserSwarmPorts('Compare the standard plan', async (_system, input) => {
    expect(input).toContain('Standard plan USD 29');
    return '{"price":29,"currency":"USD","quote":"Standard plan USD 29"}';
  }, 'desktop.json', async (command, args) => {
    expect(args.instance).toBe('desktop.json');
    members.add(args.spaceMember);
    commands.push(command);
    if (command === 'desktop_browser_state') return { ok: true, handoff: { space: `member:${args.spaceMember}` } };
    if (command === 'desktop_browser_open') expect(args.url).toBe(vendor);
    return { ok: true, url: source, snapshot: 'heading "Standard plan USD 29"' };
  });
  const space = await ports.openSpace(1);
  await expect(ports.readPrice(space, vendor)).resolves.toEqual({ vendor, price: 29, currency: 'USD', source, quote: 'Standard plan USD 29' });
  expect(members).toEqual(new Set([space]));
  expect(commands).toEqual(['desktop_browser_state', 'desktop_browser_open', 'desktop_browser_snapshot']);
});

test('asks the captain for independently verifiable assignments', async () => {
  const ports = desktopBrowserSwarmPorts('Compare three vendors', async (system, ask) => {
    expect(system).toContain('3 nonempty arrays');
    expect(system).toContain('at least two distinct groups');
    expect(ask).toBe('Compare three vendors');
    return '[["https://a.test", "https://b.test"],["https://b.test", "https://c.test"],["https://c.test", "https://a.test"]]';
  });
  await expect(ports.plan('Compare three vendors', 3)).resolves.toEqual([
    ['https://a.test/', 'https://b.test/'],
    ['https://b.test/', 'https://c.test/'],
    ['https://c.test/', 'https://a.test/'],
  ]);
});

test('rejects a receipt that declares a different member space', async () => {
  const inbox = desktopBrowserSpaceInbox(undefined, async () => ({
    ok: true, handoff: { space: 'member:someone-else', mode: 'agent' },
  }));
  await expect(inbox('swarm/1', { type: 'snapshot' })).rejects.toThrow('did not acknowledge');
});

test('refuses an amount or currency invented by the extraction model', async () => {
  const url = 'https://vendor.test/pricing';
  let extraction = { price: 39, currency: 'USD', quote: 'Standard plan USD 29' };
  const ports = desktopBrowserSwarmPorts('Compare the standard plan', async () => JSON.stringify(extraction),
    undefined, async () => ({ ok: true, url, snapshot: extraction.quote }));
  await expect(ports.readPrice('swarm/1', url)).rejects.toThrow('reported price');
  extraction = { ...extraction, price: 29, currency: 'EUR' };
  await expect(ports.readPrice('swarm/1', url)).rejects.toThrow('reported currency');
});


test('rejects separate vendor entries on the same hostname', async () => {
  const ports = desktopBrowserSwarmPorts('Compare two vendors', async () =>
    '[["https://vendor.test/old"],["https://www.vendor.test/current"]]');
  await expect(ports.plan('Compare two vendors', 2)).rejects.toThrow('one vendor hostname');
});
