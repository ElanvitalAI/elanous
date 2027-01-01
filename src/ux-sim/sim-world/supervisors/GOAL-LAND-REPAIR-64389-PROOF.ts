import { join } from 'node:path';
import { CopiedThingsService } from '../../../quick/copied.js';
import { makePhoneInvite, claimPhoneInvite } from '../../../auth/phone-keys.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { setTestStateRoot } from '../../../nexus/paths.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const WAIT_MS = 15; // wait-reason: allow one clipboard poll tick in sim-world

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64389-PROOF',
  title: 'Repaired copied-things service skips unchanged/concealed reads and exposes kinded entries to the phone route',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const universe = join(ctx.universeRoot, 'copied-64389');
    const root = join(universe, 'state', 'nexus');
    const config = join(universe, 'config');
    setElanousConfigDir(config);
    setTestStateRoot(join(universe, 'state'));

    let clipboard: string | null = null;
    let concealed = false;
    let changeCount = 1;
    let reads = 0;
    let clock = Date.now();
    const deps = {
      isClipboardSupported: () => true,
      isConcealed: () => concealed,
      readClipboardChangeCount: () => changeCount,
      readClipboardText: async () => { reads += 1; return clipboard; },
      now: () => clock,
      computer: 'proof-computer',
      intervalMs: 5, // source: #64389
    };

    const state = createNexusState({ nexusVersion: 'sim', phase: 'test' });
    const opts = { state, eventBus: new NexusEventBus(), registry: new TabRegistry(state), metaApi: { bearerToken: 'unused', noAuth: false } };
    let service: CopiedThingsService | undefined;
    try {
      service = new CopiedThingsService(root, deps);
      // wait-reason: verify off-by-default service performs zero clipboard reads
      await new Promise((r) => setTimeout(r, WAIT_MS));
      if (reads !== 0) {
        return simWorldFailure(`expected 0 clipboard reads while off, saw ${reads}`, 'off state read clipboard');
      }

      clipboard = 'https://example.test/repaired-64389';
      changeCount = 2;
      clock += 1000;
      service.setEnabled(true, false, deps);
      // wait-reason: allow initial clipboard poll tick after enabling
      await new Promise((r) => setTimeout(r, WAIT_MS));
      const readsAfterFirst = reads;
      if (readsAfterFirst < 1) {
        return simWorldFailure(`expected at least 1 clipboard read after enabling, saw ${readsAfterFirst}`, 'custom reader not invoked');
      }

      // wait-reason: confirm unchanged changeCount does not trigger another read
      await new Promise((r) => setTimeout(r, WAIT_MS));
      if (reads !== readsAfterFirst) {
        return simWorldFailure(`expected ${readsAfterFirst} reads when changeCount unchanged, saw ${reads}`, 'unchanged changeCount re-read clipboard');
      }

      concealed = true;
      clipboard = 'concealed-secret-64389';
      changeCount = 3;
      clock += 1000;
      // wait-reason: allow poll tick for concealed clipboard entry
      await new Promise((r) => setTimeout(r, WAIT_MS));
      concealed = false;

      const snap = service.snapshot();
      if (snap.entries.some((e) => e.text === 'concealed-secret-64389')) {
        return simWorldFailure('concealed clipboard entry was stored', JSON.stringify(snap.entries));
      }

      const invite = makePhoneInvite({ dir: config });
      const claimed = claimPhoneInvite(invite.code, 'proof-phone', { dir: config });
      if (!claimed) {
        return simWorldFailure('expected phone key to be issued, saw null', 'phone key was not issued');
      }

      const phoneResponse = await routeRequest(
        new Request('http://127.0.0.1/v1/quick/copied', {
          headers: { authorization: `Bearer ${claimed.key}` },
        }),
        opts as never,
        {} as never,
        null,
        {} as never,
      );
      const phone = await phoneResponse!.json() as {
        enabled: boolean;
        entries: Array<{ id: string; kind?: string; text: string; computer: string }>;
      };
      const first = phone.entries[0];
      if (!phone.enabled || !first || first.text !== 'https://example.test/repaired-64389' || first.kind !== 'link' || first.computer !== 'proof-computer') {
        return simWorldFailure(
          'expected enabled phone response with kind=link entry',
          JSON.stringify(phone),
        );
      }

      ctx.recorder.event('repaired-copied-things-proof', {
        reads,
        kind: first.kind,
        computer: first.computer,
        count: phone.entries.length,
      });
      return { ok: true };
    } finally {
      service?.stop();
      setTestStateRoot(null);
      resetElanousConfigDir();
    }
  },
}];
