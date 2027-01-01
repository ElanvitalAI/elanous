import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { spyOn } from 'bun:test';
import { makePhoneInvite } from '../../../auth/phone-keys.js';
import { buildNexusWsBridgeAuth } from '../../../nexus/index.js';
import { PHONE_CLAIM_PATH } from '../../../nexus/api/phone-claim.js';
import * as clipboard from '../../../clipboard/index.js';
import { gateOf } from './phone-key.js';
import { shareWorld } from './share-needs-the-key.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'KEEP-A-SHARED-TEXT-AS-MY-TEXT';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A shared text on my computer',
  async run(ctx) {
    const { login, gate, end } = gateOf(ctx.universeRoot);
    const w = await shareWorld(ctx.universeRoot, key => buildNexusWsBridgeAuth(key, { configDir: ctx.universeRoot }).wsAuthVerifier!);
    let copied = '', screen = true;
    const hand = spyOn(clipboard, 'writeClipboardText').mockImplementation(async text => { if (!screen) return false; copied = text; return true; });
    try {
      const from = { 'tailscale-user-login': login, 'x-forwarded-for': '100.64.0.7' };
      const claim = await fetch(gate + PHONE_CLAIM_PATH, { method: 'POST', headers: from, body: JSON.stringify({ code: makePhoneInvite({ headquarters: true }).code, device: 'Duo' }) });
      const { token } = await claim.json() as { token: string };
      assert.equal(claim.status, 200, 'phone claim');
      assert.ok(token, 'phone key');
      const headers = { ...from, authorization: `Bearer ${token}`, 'content-type': 'application/json' };
      const get = (path: string) => fetch(gate + path, { headers });
      const send = (action: string, text: string, key: string) => fetch(gate + '/v1/share', { method: 'POST', headers, body: JSON.stringify({ key, to: { kind: 'action', id: action }, things: [{ kind: 'text', title: 'Text', text }] }) });
      const offers = await (await get('/v1/share')).json() as any;
      assert.deepEqual(offers.actions.text.map((a: any) => a.id), ['texts.add', 'clipboard.put', 'translate'], 'text offers');
      const text = 'Seoul, 1 Main Street';
      assert.equal((await send('texts.add', text, `scene-${ctx.engine}-${ctx.seed}-add`)).status, 200, 'save shared text');
      const texts = await (await get('/v1/quick/texts')).json() as any;
      assert.deepEqual(texts.texts.map((row: any) => row.text), [text], 'my texts');
      assert.equal((await send('clipboard.put', text, `scene-${ctx.engine}-${ctx.seed}-copy`)).status, 200, 'copy shared text');
      assert.equal(copied, text, 'computer clipboard');
      assert.equal((await send('texts.add', 'password=example123', `scene-${ctx.engine}-${ctx.seed}-secret`)).status, 400, 'secret refused');
      const after = await (await get('/v1/quick/texts')).json() as any;
      assert.deepEqual(after.texts.map((row: any) => row.text), [text], 'no secret saved');
      screen = false;
      const headless = await send('clipboard.put', text, `scene-${ctx.engine}-${ctx.seed}-headless`);
      const headlessBody = await headless.json() as any;
      assert.deepEqual([headless.status, headlessBody.error, headlessBody.said], [409, 'no-clipboard', '이 컴퓨터에는 복사할 곳이 없어요'], 'headless response');
      return { ok: true };
    } catch (error) {
      if (error instanceof assert.AssertionError) return simWorldFailure(`${error.message}; expected ${inspect(error.expected)}; saw ${inspect(error.actual)}`, id);
      return simWorldFailure(`expected the scene to complete; saw ${inspect(error)}`, id);
    } finally { hand.mockRestore(); w.stop(); end(); }
  },
}];
