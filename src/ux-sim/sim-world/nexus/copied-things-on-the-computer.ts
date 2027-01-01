import { chmodSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CopiedThingsService } from '../../../quick/copied.js';
import { hasConcealedClipboardType, MAC_CONCEALED_CLIPBOARD_TYPES, WIN_CONCEALED_CLIPBOARD_TYPE } from '../../../clipboard/index.js';
import { stopCopiedThingsServiceFor } from '../../../nexus/api/quick-copied.js';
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
  id: 'COPIED-THINGS-ON-THE-COMPUTER',
  title: 'Computer clipboard history is private, persistent, and phone-readable',
  async run(ctx) {
    const universe = join(ctx.universeRoot, 'copied');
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
      computer: 'sim-computer',
      intervalMs: 5, // not-policy: fast poll cadence in sim-world
    };

    const state = createNexusState({ nexusVersion: 'sim', phase: 'test' });
    const opts = { state, eventBus: new NexusEventBus(), registry: new TabRegistry(state), metaApi: { bearerToken: 'unused', noAuth: false } };
    let off: CopiedThingsService | undefined;
    let restarted: CopiedThingsService | undefined;
    let unwritableFile: string | undefined;
    try {
      // C1: Off by default -> 0 clipboard reads
      off = new CopiedThingsService(root, deps);
      await new Promise((r) => setTimeout(r, WAIT_MS));
      if (reads !== 0) return simWorldFailure(`expected 0 clipboard reads while off, saw ${reads}`, 'off state read clipboard');

      // Check concealed type helper for macOS and Windows
      if (!hasConcealedClipboardType([MAC_CONCEALED_CLIPBOARD_TYPES[0]]) ||
          !hasConcealedClipboardType([MAC_CONCEALED_CLIPBOARD_TYPES[1]]) ||
          !hasConcealedClipboardType([WIN_CONCEALED_CLIPBOARD_TYPE])) {
        return simWorldFailure('expected macOS and Windows concealed types to be detected, saw false', 'concealed type detection');
      }

      const invite = makePhoneInvite({ dir: config });
      const claimed = claimPhoneInvite(invite.code, 'sim-phone', { dir: config });
      if (!claimed) return simWorldFailure('expected phone key to be issued, saw null', 'phone key was not issued');

      const phoneCall = (path: string, init: RequestInit = {}) =>
        routeRequest(new Request(`http://127.0.0.1${path}`, { ...init, headers: { authorization: `Bearer ${claimed.key}`, ...(init.headers ?? {}) } }), opts as never, {} as never, null, {} as never);

      // Idle check: changeCount unchanged -> no extra readClipboardText call
      clipboard = '첫 번째 메모';
      changeCount = 2;
      clock += 1000;
      off.setEnabled(true, false, deps);
      await new Promise((r) => setTimeout(r, WAIT_MS));
      const readsAfterFirst = reads;
      // Wait without changing changeCount
      await new Promise((r) => setTimeout(r, WAIT_MS));
      if (reads !== readsAfterFirst) {
        return simWorldFailure(`expected ${readsAfterFirst} reads when changeCount unchanged, saw ${reads}`, 'idle read started process');
      }

      // U1: 6 clipboard changes, 2 of them secrets, plus concealed + OTP
      const changes: Array<{ text: string; secret?: boolean; concealed?: boolean }> = [
        { text: '두 번째 메모' },
        { text: 'sk-proj-1234567890abcdef1234567890abcdef', secret: true },
        { text: 'https://example.test/address' },
        { text: 'password=do-not-store', secret: true },
        { text: '첫 번째 메모' }, // E1: same text again moves up and stands once
        { text: 'https://example.test/newest' },
      ];
      for (const ch of changes) {
        clock += 1000;
        concealed = Boolean(ch.concealed);
        clipboard = ch.text;
        changeCount += 1;
        await new Promise((r) => setTimeout(r, WAIT_MS));
      }

      // C2: OTP (4-8 digits) and concealed item
      clock += 1000;
      clipboard = '123456';
      changeCount += 1;
      await new Promise((r) => setTimeout(r, WAIT_MS));

      clock += 1000;
      concealed = true;
      clipboard = 'concealed address';
      changeCount += 1;
      await new Promise((r) => setTimeout(r, WAIT_MS));
      concealed = false;

      // Flush latest snapshot to disk and verify via phone route
      const on = off.snapshot();
      const texts = on.entries.map((e) => e.text);
      const expectedTexts = ['https://example.test/newest', '첫 번째 메모', 'https://example.test/address', '두 번째 메모'];
      if (JSON.stringify(texts) !== JSON.stringify(expectedTexts)) {
        return simWorldFailure(`expected ${JSON.stringify(expectedTexts)}, saw ${JSON.stringify(texts)}`, 'entries order or dedup mismatch');
      }

      // Verify phone route returns newest first
      const phoneResponse = await phoneCall('/v1/quick/copied');
      const phone = await phoneResponse!.json() as { enabled: boolean; entries: Array<{ id: string; kind: string; text: string; computer: string; pinned: boolean }> };
      if (!phone.enabled || phone.entries[0]?.text !== 'https://example.test/newest' || phone.entries[0]?.kind !== 'link' || phone.entries[0]?.computer !== 'sim-computer') {
        return simWorldFailure(`expected enabled newest link from sim-computer, saw ${JSON.stringify(phone.entries[0])}`, 'phone route did not return newest link');
      }

      // C2: secrets, OTP, concealed must never reach file or route
      const file = join(root, 'copied-things.json');
      const fileRaw = existsSync(file) ? readFileSync(file, 'utf8') : '';
      if (!fileRaw || /password=do-not-store|sk-proj-|123456|concealed address/u.test(fileRaw)) {
        return simWorldFailure('expected no secrets, OTP, or concealed text in file, saw forbidden content', 'secret or concealed item reached file');
      }

      // C1: Restart preserves entries; pin outlives 7 days
      off.stop();
      stopCopiedThingsServiceFor(root);
      const pinId = phone.entries[1]!.id; // '첫 번째 메모'
      const pinResp = await phoneCall('/v1/quick/copied', { method: 'POST', body: JSON.stringify({ id: pinId, pinned: true }), headers: { 'content-type': 'application/json' } });
      if (pinResp?.status !== 200) return simWorldFailure(`expected 200 on pin, saw ${pinResp?.status}`, 'pin failed');

      clock += 8 * 24 * 60 * 60 * 1000; // advance 8 days (> 7 days)
      restarted = new CopiedThingsService(root, { ...deps, readClipboardText: async () => null });
      const afterRestart = restarted.snapshot();
      if (afterRestart.entries.length !== 1 || afterRestart.entries[0]?.text !== '첫 번째 메모' || !afterRestart.entries[0]?.pinned) {
        return simWorldFailure(`expected only pinned entry after 8 days, saw ${JSON.stringify(afterRestart.entries)}`, 'restart or pin retention failed');
      }

      // C3: Deleting one removes that row from file; deleting all removes all rows from file
      stopCopiedThingsServiceFor(root);
      const delOneResp = await phoneCall(`/v1/quick/copied?id=${encodeURIComponent(pinId)}`, { method: 'DELETE' });
      if (delOneResp?.status !== 200) return simWorldFailure(`expected 200 on delete, saw ${delOneResp?.status}`, 'route deletion failed');
      const afterDelOne = JSON.parse(readFileSync(file, 'utf8')).entries as Array<{ id: string }>;
      if (afterDelOne.some((row) => row.id === pinId)) {
        return simWorldFailure(`expected ${pinId} removed from file after delete, saw still present`, 'delete left row in file');
      }
      const delAllResp = await phoneCall('/v1/quick/copied', { method: 'DELETE' });
      if (delAllResp?.status !== 200) return simWorldFailure(`expected 200 on delete-all, saw ${delAllResp?.status}`, 'route delete-all failed');
      const afterDelAll = JSON.parse(readFileSync(file, 'utf8')).entries as Array<{ id: string }>;
      if (afterDelAll.length !== 0) {
        return simWorldFailure(`expected 0 entries in file after delete-all, saw ${afterDelAll.length}`, 'delete-all left rows in file');
      }

      // E2: Unwritable file says so in the list instead of losing silently
      unwritableFile = join(root, 'copied-things.json');
      chmodSync(root, 0o500);
      const errSnap = restarted.delete(); // triggers save() which fails with EACCES
      chmodSync(root, 0o700);
      if (errSnap.error !== 'history-unavailable') {
        return simWorldFailure(`expected error 'history-unavailable' on unwritable store, saw ${JSON.stringify(errSnap.error)}`, 'unwritable file failed silently');
      }

      ctx.recorder.event('copied-things', {
        disabledReads: 0,
        newest: 'link',
        phoneKey: true,
        restart: true,
        secretStored: false,
        deletedFromFile: true,
        dedupMovedUp: true,
        unwritableReported: true,
      });
      return { ok: true };
    } finally {
      if (unwritableFile) { try { chmodSync(root, 0o700); } catch { /* ignore */ } }
      off?.stop();
      restarted?.stop();
      stopCopiedThingsServiceFor(root);
      resetElanousConfigDir();
      setTestStateRoot(null);
    }
  },
}];
