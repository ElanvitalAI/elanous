import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CompanionHub } from '../../../browser-companion/hub.js';
import { createCompanion, ExtSocket, fakeChrome, POLICY, waitFor } from '../../../browser-companion/companion-scene-fixture.js';
import type { SimWorldScenario } from '../types.js';

const cases = ['PROOF', 'REPEATED-LOSS', 'PROFILE-HANDOFF', 'RETRY-AFTER-HANDOFF', 'STALE-WELCOME', 'DENIED'] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(kind => ({
  id: `GOAL-BROWSER-HUB-COMPANION-RECONNECT-${kind}`,
  title: `Real companion hub reconnect: ${kind}`,
  async run({ recorder }) {
    const home = mkdtempSync(join(tmpdir(), 'hub-reconnect-'));
    const logs: string[] = [];
    let hub = new CompanionHub({ home, port: 0, log: line => logs.push(line) });
    const { port, code } = hub.start();
    const makeProfile = () => {
      const timers = new Map<number, () => void>();
      let sequence = 0;
      const sockets: ExtSocket[] = [];
      class Socket extends ExtSocket {
        constructor(url: string) { super(url); sockets.push(this); }
      }
      const fake = fakeChrome([]);
      const companion = createCompanion({ chrome: fake.chrome, WebSocketImpl: Socket,
        policy: { ...POLICY, port }, retryClock: {
          setTimeout(fn: () => void, ms: number) {
            assert.equal(ms, 3000);
            timers.set(++sequence, fn);
            return sequence;
          },
          clearTimeout(id: number) { timers.delete(id); },
        },
      });
      return { companion, timers, sockets, fake,
        tick() {
          assert.equal(timers.size, 1, 'exactly one retry must be scheduled');
          const [id, fn] = [...timers][0]!;
          timers.delete(id); fn();
        },
      };
    };
    const first = makeProfile();
    const second = makeProfile();
    try {
      await first.companion.connect(code);
      await waitFor(() => first.companion.status().paired);
      const token = first.fake.store.elanousToken;
      if (kind === 'STALE-WELCOME') {
        first.companion.disconnect();
        // Hold the token write of the next welcome until the person has disconnected.
        const local = first.fake.chrome.storage.local, write = local.set;
        let release: (() => void) | undefined;
        local.set = async value => { await new Promise<void>(done => { release = done; }); await write(value); };
        await first.companion.connect();
        await waitFor(() => release !== undefined);
        first.companion.disconnect();
        release!();
        await new Promise(done => setTimeout(done, 20));
        assert.equal(first.companion.status().paired, false, 'a finished write must not revive a closed connection');
        assert.equal(first.companion.status().connected, false);
        assert.equal(first.timers.size, 0);
        recorder.event('companion.stale-welcome', { paired: false });
        return { ok: true };
      }
      if (kind === 'DENIED') {
        await second.companion.connect('not-the-code');
        await waitFor(() => second.companion.status().error !== '' && !second.companion.status().connected);
        assert.equal(second.timers.size, 0, 'a refused pairing is never retried');
        assert.match(second.companion.status().error, /did not match/);
        assert.equal(first.companion.status().paired, true);
        recorder.event('companion.denied', { retry: false });
        return { ok: true };
      }
      // Hub crash at the real WebSocket entry point, not a private state mutation.
      hub.stop();
      await waitFor(() => first.timers.size === 1);
      assert.equal(first.companion.status().paired, false);
      if (kind === 'REPEATED-LOSS') {
        first.tick(); // the hub is still absent
        await waitFor(() => first.timers.size === 1);
        assert.equal(first.sockets.length, 2);
        assert.equal(first.companion.status().paired, false);
      }
      hub = new CompanionHub({ home, port, log: line => logs.push(line) });
      hub.start();
      if (kind === 'RETRY-AFTER-HANDOFF') {
        // The person picks the second profile while the first one still waits to retry.
        await second.companion.connect(hub.pairingCode());
        await waitFor(() => second.companion.status().paired);
        first.tick();
        await waitFor(() => first.sockets.length === 2 && /Another browser profile/.test(first.companion.status().error));
        assert.equal(first.companion.status().paired, false);
        assert.equal(first.timers.size, 0, 'the refused profile stops retrying');
        assert.equal(second.companion.status().paired, true, 'the chosen profile stays connected');
        // Choosing the first profile again still works.
        await first.companion.connect();
        await waitFor(() => first.companion.status().paired && !second.companion.status().connected);
        recorder.event('companion.retry-after-handoff', { chosenKept: true });
        return { ok: true };
      }
      first.tick();
      await waitFor(() => first.companion.status().paired);
      assert.equal(first.fake.store.elanousToken, token, 'restart reuses persisted pairing');
      assert.equal(first.timers.size, 0);
      assert.equal(first.sockets.length, kind === 'REPEATED-LOSS' ? 3 : 2);
      assert.equal(logs.filter(line => line === '[companion] paired a new extension').length, 1);
      recorder.event('companion.reconnected', { automatic: true, pairedAgain: false });
      if (kind === 'PROFILE-HANDOFF') {
        await second.companion.connect(hub.pairingCode());
        await waitFor(() => second.companion.status().paired && !first.companion.status().connected);
        assert.equal(first.timers.size, 0, 'displaced profile must not fight the new owner');
        assert.match(first.companion.status().error, /Another browser profile/);
        assert.notEqual(second.fake.store.elanousToken, token);
        // Explicitly selecting the first profile is allowed; its old token still works.
        await first.companion.connect();
        await waitFor(() => first.companion.status().paired && !second.companion.status().connected);
        assert.equal(second.timers.size, 0);
        assert.equal(first.fake.store.elanousToken, token);
        recorder.event('companion.profile-handoff', { explicit: true, retryFight: false });
      }
      if (kind === 'REPEATED-LOSS') {
        hub.stop();
        await waitFor(() => first.timers.size === 1);
        first.companion.disconnect();
        assert.equal(first.timers.size, 0, 'explicit disconnect cancels pending retry');
        recorder.event('companion.retry-cancelled', { pending: 0 });
      }
      return { ok: true };
    } finally {
      first.companion.disconnect(); second.companion.disconnect(); hub.stop();
      rmSync(home, { recursive: true, force: true });
    }
  },
}));
