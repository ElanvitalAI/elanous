// The actual Quick page and authenticated route; the two OS clipboards are the played outside world.
import { spyOn } from 'bun:test';
import { withPhonePage } from '../../../../apps/pwa/src/components/quick/quick-page-sim';
import { makePhoneInvite } from '../../../auth/phone-keys.js';
import * as clipboard from '../../../clipboard/index.js';
import { PHONE_CLAIM_PATH } from '../../../nexus/api/phone-claim.js';
import { buildNexusWsBridgeAuth } from '../../../nexus/index.js';
import { endActions } from '../../../nexus/api/actions.js';
import { gateOf } from '../nexus/phone-key.js';
import { shareWorld } from '../nexus/share-needs-the-key.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'COPIED-ON-THE-PHONE-TO-MY-COMPUTER';
const want = (what: string, seen: unknown, expected: unknown) => {
  if (JSON.stringify(seen) !== JSON.stringify(expected)) throw new Error(`${what}: expected ${JSON.stringify(expected)}, saw ${JSON.stringify(seen)}`);
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A press brings the phone clipboard to the computer, except secrets and refused reads',
  async run(ctx) {
    const { login, gate, end } = gateOf(ctx.universeRoot);
    let computer = '', writes = 0;
    const outside = spyOn(clipboard, 'writeClipboardText').mockImplementation(async (text) => { computer = text; writes += 1; return true; });
    const w = await shareWorld(ctx.universeRoot, (key) => buildNexusWsBridgeAuth(key, { configDir: ctx.universeRoot }).wsAuthVerifier!);
    try {
      const from = { 'tailscale-user-login': login, 'x-forwarded-for': '100.64.0.7' };
      const claim = await fetch(gate + PHONE_CLAIM_PATH, { method: 'POST', headers: from, body: JSON.stringify({ code: makePhoneInvite({ headquarters: true }).code, device: 'Duo' }) });
      const { token } = await claim.json() as { token: string };
      want('phone key issued', !!token, true);
      const headers = { ...from, authorization: `Bearer ${token}`, 'accept-language': 'ko-KR' };
      const snapshot = async () => (await (await fetch(`${gate}/v1/quick/copied`, { headers })).json()) as { entries: Array<{ text: string }> };
      await withPhonePage({ baseUrl: gate, headers }, async (p) => {
        await p.until('copied things tab', () => p.buttons('quick.page').includes('복사한 것'));
        want('no clipboard read on opening', p.reads, 0);
        await p.button('복사한 것');
        await p.until('phone button', () => p.has('quick.from-phone'));
        want('no clipboard read on selecting the list', p.reads, 0);
        const link = 'https://example.test/address';
        p.clipboardText = link;
        await p.button('폰에서 복사한 것 넣기');
        await p.until('the link at the top', () => p.rows()[0]?.includes(link) === true);
        want('one read', p.reads, 1);
        want('computer clipboard', computer, link);
        want('computer history top', (await snapshot()).entries[0]?.text, link);
        p.clipboardText = 'password=do-not-store';
        await p.button('폰에서 복사한 것 넣기');
        await p.until('secret refusal', () => p.words().includes('비밀 값이라 넣지 않았어요'));
        want('secret not written', [computer, writes], [link, 1]);
        want('secret not saved', (await snapshot()).entries.map(row => row.text), [link]);
        p.denyRead = true;
        await p.button('폰에서 복사한 것 넣기');
        await p.until('permission guidance', () => p.words().includes('iOS 설정에서 붙여넣기를 허용하고 다시 눌러 주세요.'));
        want('denied read did not send', [p.reads, computer, writes], [3, link, 1]);
      });
      ctx.recorder.event('phone-copy', { reads: 3, accepted: 1, secrets: 0, denied: 1 });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), id);
    } finally { endActions(); w.stop(); end(); outside.mockRestore(); }
  },
}];
