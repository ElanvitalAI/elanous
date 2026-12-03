// CLI · NEXUS daemon liveness hint (survivor of the 2026-07-24
// entry-mode switch removal). `isNexusDaemonLive` is a query, not a
// router — it can never send bare `elanous` anywhere but the dashboard.

import { describe, expect, test } from 'bun:test';

import {
  isNexusDaemonLive,
  nexusDaemonLiveHint,
} from '../src/cli/nexus-daemon-hint.js';

describe('isNexusDaemonLive · liveness query', () => {
  test('live same-host lock → true', () => {
    expect(isNexusDaemonLive({ lockProbe: () => ({ alive: true, sameHost: true }) })).toBe(true);
  });

  test('no lock → false', () => {
    expect(isNexusDaemonLive({ lockProbe: () => ({ alive: false, sameHost: false }) })).toBe(false);
  });

  test('lock held by another host → false (not our daemon)', () => {
    expect(isNexusDaemonLive({ lockProbe: () => ({ alive: true, sameHost: false }) })).toBe(false);
  });
});

describe('nexusDaemonLiveHint · banner copy', () => {
  test('says it runs in the background and how to open it — no internal words', () => {
    const s = nexusDaemonLiveHint();
    expect(s).toBe('[elanous] Elanous is also running in the background — open the web app with `elanous nexus pwa show`');
    expect(s).not.toMatch(/entry:|dashboard|NEXUS daemon/);
  });
});
