import { expect, test } from 'bun:test';
import { healthStrip, healthWarnings, summaryLine, type HomeBody } from './desktop-home';
import { DesktopHealthDoctor } from './desktop-health-doctor';
import { runDesktopHealthDoctor } from '../../../desktop/src/health-doctor';

test('Home scene: a failed worker source is not presented as a quiet system', () => {
  const home: HomeBody = {
    ok: true,
    at: '2026-12-03T14:00:00Z',
    needsYou: { source: 'decisions', ok: true, items: [], total: 0 },
    working: {
      workers: { source: 'worker-registry', ok: false, items: [], total: 0, error: 'unavailable' },
      elans: { source: 'elan-ledger', ok: true, items: [], total: 0 },
    },
    noticed: { source: null, ok: true, items: [], total: 0 },
  };
  const health = healthStrip(home, [], 15);
  expect(health.map((item) => `${item.label}:${item.status}`)).toEqual(['Elanous is running:ok', '1 panel could not load:need']);
  expect(summaryLine(home, healthWarnings(health))).toBe('Some activity could not be checked. Nothing needs you. 1 thing needs a look.');
});

test('Home scene: stopped daemon warns, runs doctor once, then asks for help', async () => {
  const health = healthStrip(null, null, 15);
  expect(health.map((item) => `${item.label}:${item.status}`)).toEqual(["Can't reach Elanous:need"]);
  const states: string[] = [];
  let attempts = 0;
  const doctor = new DesktopHealthDoctor(() => runDesktopHealthDoctor('http://127.0.0.1:1234', async () => {
    attempts++;
    return { kind: 'wake-failed', distro: 'Ubuntu', detail: 'service stopped' };
  }), (state) => states.push(state));
  await doctor.unreachable();
  await doctor.unreachable();
  expect(attempts).toBe(1);
  expect(states).toEqual(['checking', 'needs-you']);
  const recovered: string[] = [];
  const retry = new DesktopHealthDoctor(() => runDesktopHealthDoctor('http://127.0.0.1:1234', async () => ({
    state: 'up', baseUrl: 'http://127.0.0.1:1234',
  })), (state) => recovered.push(state));
  await retry.unreachable();
  expect(recovered).toEqual(['checking', 'recovered']);
  expect(await runDesktopHealthDoctor('http://127.0.0.1:1234', async () => ({
    state: 'up', baseUrl: 'http://127.0.0.1:5678',
  }))).toBe(false);
});
