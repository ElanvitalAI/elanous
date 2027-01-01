// The real quick route and real owner doors; only the phone and its network are played.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withPhonePage } from '../../../../apps/pwa/src/components/quick/quick-page-sim';
import { makePhoneInvite } from '../../../auth/phone-keys.js';
import { endActions } from '../../../nexus/api/actions.js';
import { PHONE_CLAIM_PATH } from '../../../nexus/api/phone-claim.js';
import { buildNexusWsBridgeAuth } from '../../../nexus/index.js';
import { nexusRootDir } from '../../../nexus/paths.js';
import { gateOf } from '../nexus/phone-key.js';
import { shareWorld } from '../nexus/share-needs-the-key.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'CHOOSE-WHAT-STANDS-ON-MY-BUTTONS';
const want = (what: string, seen: unknown, expected: unknown) => {
  if (JSON.stringify(seen) !== JSON.stringify(expected)) throw new Error(`${what}: expected ${JSON.stringify(expected)}, saw ${JSON.stringify(seen)}`);
};
const names = ['말하기 시험', '지금 상태 시험', '사무실 켜기 시험', '갈무리 시험', '다섯째 시험', '새 행동 시험'];
const ids = ['choose-one', 'choose-two', 'choose-three', 'choose-four', 'choose-five', 'choose-new'];
const yaml = (at: number) => `version: action@1\nid: ${ids[at]}\ntitle: { ko: ${names[at]}, en: Choice ${at} }\nicon: chart.bar\nkind: look\nrun: { do: status }\n`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A phone chooses and orders widget actions, and an action disappears', brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const root = ctx.universeRoot, { login, gate, end } = gateOf(root);
    const world = await shareWorld(root, key => buildNexusWsBridgeAuth(key, { configDir: root }).wsAuthVerifier!);
    try {
      const dir = join(nexusRootDir(), 'actions'); mkdirSync(dir, { recursive: true });
      for (let i = 0; i < 5; i++) writeFileSync(join(dir, `${ids[i]}.yaml`), yaml(i));
      const from = { 'tailscale-user-login': login, 'x-forwarded-for': '100.64.0.7' };
      const claim = await fetch(gate + PHONE_CLAIM_PATH, { method: 'POST', headers: from, body: JSON.stringify({ code: makePhoneInvite({ headquarters: true }).code, device: 'Duo' }) });
      want('phone claim status', claim.status, 200);
      const key = (await claim.json() as { token: string }).token;
      const headers = { ...from, authorization: `Bearer ${key}`, 'accept-language': 'ko-KR' };
      const glance = async () => {
        const response = await fetch(gate + '/v1/glance', { headers });
        want('glance status', response.status, 200);
        return ((await response.json()) as { actions: Array<{ id: string }> }).actions.map(a => a.id);
      };
      want('initial selection', await glance(), []);
      await withPhonePage({ baseUrl: gate, headers }, async p => {
        await p.until('quick page loaded', () => p.rows().length > 0);
        await p.button('고치기');
        await p.until('button choices loaded', () => p.buttons('quick.chosen').includes(`고르기 ${names[0]}`) || p.buttons('quick.chosen').includes(`${names[0]} 고르기`));
        for (const name of names.slice(0, 5)) await p.button(`${name} 고르기`, 'quick.chosen');
        await p.dragChosen(names[4]!, names[2]!);
        await p.button(`${names[0]} 아래로`, 'quick.chosen');
        const shown = p.words();
        const small = `${names[1]} · ${names[0]} · ${names[4]} · ${names[2]}`;
        const wide = `${small} · ${names[3]}`;
        want('small widget preview', shown.includes(`작은 위젯 미리보기 ${small}`), true);
        want('wide widget preview', shown.includes(`넓은 위젯 미리보기 ${wide}`), true);
        await p.button('버튼 선택 저장', 'quick.chosen');
        await p.until('choice saved', () => p.words().includes('버튼 선택을 저장했습니다'));
        want('glance order after phone save', await glance(), [ids[1], ids[0], ids[4], ids[2], ids[3]]);
      });
      rmSync(join(dir, `${ids[4]}.yaml`));
      writeFileSync(join(dir, `${ids[5]}.yaml`), yaml(5));
      want('glance prunes missing action without adding the new one', await glance(), [ids[1], ids[0], ids[2], ids[3]]);
      await withPhonePage({ baseUrl: gate, headers }, async p => {
        await p.until('quick page after removal', () => p.rows().length > 0); await p.button('고치기');
        await p.until('remaining choices loaded', () => p.buttons('quick.chosen').includes(`${names[0]} 아래로`));
        want('phone shows remaining selection without a hole', p.buttons('quick.chosen').filter(x => x.endsWith(' 빼기')), [names[1], names[0], names[2], names[3]].map(n => `${n} 빼기`));
        want('new action is available but not chosen', p.buttons('quick.chosen').includes(`${names[5]} 고르기`), true);
      });
      writeFileSync(join(dir, `${ids[4]}.yaml`), yaml(4));
      want('a restored action does not choose itself', await glance(), [ids[1], ids[0], ids[2], ids[3]]);
      await withPhonePage({ baseUrl: gate, headers }, async p => {
        await p.until('quick page reopened', () => p.rows().length > 0); await p.button('고치기');
        await p.until('saved choices reopened', () => p.buttons('quick.chosen').includes(`${names[0]} 아래로`));
        const buttons = p.buttons('quick.chosen');
        want('restored action offered but not selected', buttons.includes(`${names[4]} 고르기`), true);
        want('new action offered but not selected', buttons.includes(`${names[5]} 고르기`), true);
        const selected = buttons.filter(x => x.endsWith(' 빼기'));
        want('phone reads the same order as glance', selected, [names[1], names[0], names[2], names[3]].map(n => `${n} 빼기`));
      });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : `expected successful scenario, saw ${String(error)}`, id); }
    finally { endActions(); world.stop(); end(); }
  },
}];
