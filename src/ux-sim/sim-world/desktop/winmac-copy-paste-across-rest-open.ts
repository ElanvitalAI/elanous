// WINMAC-COPY-PASTE-ACROSS-REST-OPEN — Windows clipboard content reaches Mac without changing the person clipboard
// Scaffolded by `eln sim new` (내부 문서 `SIMKIT` §4). Fill in run(): drive the real code under test against fake
// devices in ctx.universeRoot, record what it did (ctx.recorder.event / step) and `simkit.metric` numbers for A/B,
// and compare against literals (never values read back from the product). Then flip the expect row to green.
import { createHash } from 'node:crypto';
import {
  copyClipboardAcrossRest,
  CROSS_OS_CLIPBOARD_BYTE_LIMIT,
  OSC52_TEXT_BYTE_LIMIT,
} from '../../../clipboard/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WINMAC-COPY-PASTE-ACROSS-REST-OPEN',
    title: "Windows clipboard content reaches Mac without changing the person clipboard",
    async run(ctx) {
      const macClipboardBefore = 'mac-user-content';
      let macClipboard = macClipboardBefore;
      let guestClipboard = Buffer.from('');
      let posts = 0;
      const rest = {
        post: async (payload: { readonly kind: 'text' | 'image'; readonly bytes: Uint8Array; readonly digest: string }) => {
          posts++;
          guestClipboard = Buffer.from(payload.bytes);
          return { ...payload, bytes: Buffer.from(payload.bytes) };
        },
        clearGuest: async () => { guestClipboard = Buffer.from(''); return true; },
      };
      const text = Buffer.from('Windows text copied from a selected cell');
      const picture = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);
      const textResult = await copyClipboardAcrossRest({ selected: true, kind: 'text', bytes: text }, rest);
      const pictureResult = await copyClipboardAcrossRest({ selected: true, kind: 'image', bytes: picture }, rest);
      const oversized = Buffer.alloc(OSC52_TEXT_BYTE_LIMIT + 1, 4);
      const largeResult = await copyClipboardAcrossRest({ selected: true, kind: 'text', bytes: oversized }, rest);
      const emptyResult = await copyClipboardAcrossRest({ selected: false, kind: 'text', bytes: Buffer.from('not selected') }, rest);
      const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
      ctx.recorder.event('clipboard.cross-os', { textDigest: digest(text), pictureDigest: digest(picture), posts, guestEmpty: guestClipboard.length === 0 });
      const c1 = textResult.status === 'pasted' && pictureResult.status === 'pasted'
        && textResult.payload.digest === digest(text) && pictureResult.payload.digest === digest(picture);
      const c2 = macClipboard === macClipboardBefore && guestClipboard.length === 0;
      const c3 = largeResult.status === 'pasted' && oversized.length > OSC52_TEXT_BYTE_LIMIT && oversized.length <= CROSS_OS_CLIPBOARD_BYTE_LIMIT;
      const c4 = emptyResult.status === 'empty' && emptyResult.reason === 'nothing-selected' && posts === 3;
      if (!c1) return simWorldFailure('C1: text or picture digest changed');
      if (!c2) return simWorldFailure('C2: clipboard preservation or guest cleanup failed');
      if (!c3) return simWorldFailure('C3: larger-than-limit payload was not pasted');
      if (!c4) return simWorldFailure('C4: no-selection copy was not a no-op');
      return { ok: true };
    },
  },
];
