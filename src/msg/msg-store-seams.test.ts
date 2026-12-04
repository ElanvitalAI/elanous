// CHAIN-CUT-7 — the late-bound seams in msg-store-seams.ts still reach the real modules, and the real modules still satisfy the seam
// types (compile-time assignments below: a renamed export or a changed signature fails the typecheck of this test).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as stewardMail from '../kit/mail-route/steward-mail.js';
import * as msgWake from '../loops/msg-wake.js';
import { msgWakeSeam, stewardMailSeam, type MsgWakeSeam, type StewardMailSeam } from './msg-store-seams.js';

const stewardContract: StewardMailSeam = stewardMail;
const wakeContract: MsgWakeSeam = msgWake;

describe('msg-store late-bound seams', () => {
  test('each seam resolves to the same module object a static import loads', () => {
    expect(stewardMailSeam().stewardRoute).toBe(stewardContract.stewardRoute);
    expect(stewardMailSeam().readStewardMailPolicy).toBe(stewardContract.readStewardMailPolicy);
    expect(msgWakeSeam().resolveSeatStateRoot).toBe(wakeContract.resolveSeatStateRoot);
    expect(msgWakeSeam().resolveWake).toBe(wakeContract.resolveWake);
  });

  test('msg-store and dormant-reroute name no literal path into steward-mail or msg-wake (the cut stays cut)', () => {
    for (const file of ['msg-store.ts', 'dormant-reroute.ts', 'msg-store-seams.ts', 'baton-copy.ts', 'op-proxy-lesson.ts']) {
      const src = readFileSync(join(import.meta.dir, file), 'utf8');
      expect({ file, hit: /['"][./]*\/(?:kit\/mail-route\/steward-mail|loops\/msg-wake)\.js['"]\)/.test(src) }).toEqual({ file, hit: false });
      expect({ file, store: /from '\.\/msg-store\.js'/.test(src) }).toEqual({ file, store: false });
    }
  });
});
