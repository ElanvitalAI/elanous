// QUICK-PAGE-ON-THE-PHONE — the shipped page, reached from the «+» of the chat, on a phone with a key of its own, through the real gate of a headquarters. Played:
// the browser of the phone, `tailscale whois`, the brain and the conversation in which work is done. What is found by two letters does its thing with one more press.
import { spyOn } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withPhonePage, type PlayedPhone } from '../../../../apps/pwa/src/components/quick/quick-page-sim';
import { makePhoneInvite } from '../../../auth/phone-keys.js';
import { DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import * as coreTurn from '../../../core-turn/run-core-turn.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { endActions } from '../../../nexus/api/actions.js';
import { PHONE_CLAIM_PATH } from '../../../nexus/api/phone-claim.js';
import { buildNexusWsBridgeAuth } from '../../../nexus/index.js';
import { nexusRootDir } from '../../../nexus/paths.js';
import { gateOf } from '../nexus/phone-key.js';
import { shareWorld } from '../nexus/share-needs-the-key.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'QUICK-PAGE-ON-THE-PHONE';
class Wrong extends Error {}
const want = (what: string, seen: unknown, expected: unknown): void => { if (JSON.stringify(seen) !== JSON.stringify(expected)) throw new Wrong(`${what}: expected ${JSON.stringify(expected)}, saw ${JSON.stringify(seen)}`); };
const holds = (what: string, yes: boolean, seen: unknown): void => { if (!yes) throw new Wrong(`${what}: saw ${JSON.stringify(seen)}`); };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'One box on the phone finds an action, a text and a copied thing by two letters, says a sum, and asks before anything goes out', brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const root = ctx.universeRoot, mark = `${ctx.engine}${ctx.seed}`, { login, gate, end } = gateOf(root), begun: string[] = [];
    class Played extends ExecRequestRunner { override submit(...[text, files, from]: Parameters<ExecRequestRunner['submit']>) { return super.submit(text, files, from, async () => { begun.push(text); return { said: '보냈어요.', sessionId: 'played' }; }); } }
    mkdirSync(join(nexusRootDir(), 'actions'), { recursive: true });
    const w = await shareWorld(root, (key) => buildNexusWsBridgeAuth(key, { configDir: root }).wsAuthVerifier!, undefined, { history: new DaemonSessionHistory({ diskDir: join(root, 'chats') }), toolCwd: root }, { execRequests: new Played() });
    const turns: string[] = [], brain = spyOn(coreTurn, 'runCoreTurn').mockImplementation(async (turn) => { turns.push(JSON.stringify(turn.messages ?? '')); turn.callbacks?.onTurnComplete?.([{ role: 'assistant', content: '네.' }]); return { stopReason: 'end_turn', finalText: '네.' }; });
    let stopped = false;
    try {
      const place = nexusRootDir(); mkdirSync(join(place, 'actions'), { recursive: true });
      writeFileSync(join(place, 'actions', 'my-letter.yaml'), `version: action@1\nid: letter-${mark}\ntitle: { ko: 거래처에 편지, en: My letter }\nkind: send-out\nrun: { work: { ko: 거래처에 편지를 보내 줘, en: Send the letter } }\n`);
      // What the computer collected before; this server has no clipboard of its own.
      writeFileSync(join(place, 'copied-things.json'), JSON.stringify({ version: 1, enabled: true, entries: [[1, `회의실 와이파이 안내 ${mark}`], [2, '주문 번호 A-1207']].map(([n, text]) => ({ id: `c${n}`, text, when: Date.now() - Number(n) * 60_000, computer: 'office', pinned: false })) }));
      const from = { 'tailscale-user-login': login, 'x-forwarded-for': '100.64.0.7' };
      const key = (await (await fetch(gate + PHONE_CLAIM_PATH, { method: 'POST', headers: from, body: JSON.stringify({ code: makePhoneInvite({ headquarters: true }).code, device: 'Duo' }) })).json() as { token: string }).token;
      const headers = { ...from, authorization: `Bearer ${key}`, 'accept-language': 'ko-KR' };
      const get = async (path: string) => (await fetch(gate + path, { headers })).json() as Promise<any>;
      for (const [word, name, text] of [['juso', '우리 집 주소', `서울시 어느 길 ${mark}`], ['insa', '방문 인사', '{{ask:이름}} 님, {{date}} 에 봬요. {{ask:이름}} 님만 오세요.']]) want('a text of the computer', (await fetch(`${gate}/v1/quick/texts`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ word, name, text }) })).status, 200);

      want('a link of the computer', (await fetch(`${gate}/v1/quick/links`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ keyword: 'jido', title: '지도에서 찾기', url: 'https://maps.example/search?q={어디}&near=home' }) })).status, 200);

      await withPhonePage({ baseUrl: gate, headers }, async (p: PlayedPhone) => {
        await p.until('the rows of the page', () => p.rows().length > 6);
        const all = p.words();
        for (const one of ['빠른 것', '행동', '내 글', '내 링크', '복사한 것', '물어보기', '우리 집 주소', '주문 번호 A-1207']) holds(`the page says «${one}»`, all.includes(one), all);

        await p.type('주소'); want('two letters find the text', p.rows().length, 1);
        await p.row('우리 집 주소'); want('one press copies it', p.copied, [`서울시 어느 길 ${mark}`]);
        await p.until('the word that it is copied', () => p.words().includes('복사했어요'));
        await p.type('와이'); await p.row('와이파이'); want('the copied thing is copied again', p.copied.at(-1), `회의실 와이파이 안내 ${mark}`);

        await p.type('인사'); await p.row('방문 인사'); want('a blank is asked here first', [p.copied.length, p.has('quick.fill')], [2, true]);
        await p.fill(0, '$& {{date}} 지우', 'quick.fill'); await p.send('quick.fill');
        const now = new Date(), day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        want('the filled text, and what was typed stays as it was typed', p.copied.at(-1), `$& {{date}} 지우 님, ${day} 에 봬요. $& {{date}} 지우 님만 오세요.`);

        await p.type('지도'); want('two letters find the link', p.rows().length, 1); await p.row('지도에서 찾기'); want('its blank is asked first', [p.opened.length, p.has('quick.fill')], [0, true]);
        await p.fill(0, '성수 카페 & 빵', 'quick.fill'); await p.send('quick.fill'); want('the address that opens', p.opened, [`https://maps.example/search?q=${encodeURIComponent('성수 카페 & 빵')}&near=home`]);

        await p.type('1250*12'); await p.button(p.buttons('quick.page').find((one) => one.includes('15,000') || one.includes('15000'))!); want('a sum', p.copied.at(-1)?.replace(',', ''), '15000');
        p.deny = true; await p.type('주문'); await p.row('주문 번호'); holds('a copy that the phone refused is given by hand', p.words().includes('길게 눌러'), p.words()); p.deny = false;
        await p.button('복사', 'quick.said'); want('a second press retries copying after the phone refused', p.copied.at(-1), '주문 번호 A-1207');

        await p.type('결정'); await p.row('결정'); await p.until('the screen of the action', () => p.went.length > 0); want('an action that looks opens its screen, without the name of the app twice', p.went, ['/waiting/']);
        await p.type(`우유 두 개 ${mark}`); await p.button(p.buttons('quick.typed').find((one) => one.startsWith('갈무리'))!, 'quick.typed');
        await p.until('what was typed is kept', () => p.words().includes('갈무리에 넣었어요'));
        holds('it stands in Saved', JSON.stringify(await get('/v1/saved')).includes(`우유 두 개 ${mark}`), 'not there');
        await p.type(''); await p.row('물어보기'); await p.fill(0, `오늘 비 와? ${mark}`, 'quick.fill'); await p.send('quick.fill');
        await p.until('it was asked', () => p.words().includes('물어봤어요')); await p.until('the brain got the question', () => turns.some((one) => one.includes(mark)));

        await p.type('편지'); await p.row('거래처에 편지'); await p.until('the whole question', () => p.has('quick.question') && p.words().includes('할까요?'));
        const card = p.words(); holds('the ordinary question with its own words', ['허락이 필요해요', '거래처에 편지를 보내 줘', '지문'].every((one) => card.includes(one)), card);
        want('a page without the finger offers no yes', p.buttons('quick.question'), ['아니요']);
        await p.button('아니요', 'quick.question'); await p.until('the word of the no', () => p.words().includes('아무 일도 하지 않았어요')); want('nothing went out', begun, []);
        await p.row('거래처에 편지'); await p.until('an answered question is not shown as an open one', () => p.words().includes('이미 답한 물음')); want('no card', p.has('quick.question'), false);

        await p.type(''); await p.until('the used ones', () => p.rows().length > 6); holds('what was used last stands first', p.rows()[0]!.includes('거래처에 편지') && p.rows()[1]!.includes('물어보기'), p.rows().slice(0, 3));

        await p.button('고치기'); await p.button('글 넣기'); await p.fill(0, '계좌 안내', 'quick.edit'); await p.fill(1, 'password=example123', 'quick.edit'); await p.send('quick.edit');
        await p.until('a secret is not kept', () => p.words().includes('금고'));
        await p.fill(1, '입금은 월말에요', 'quick.edit'); await p.send('quick.edit'); await p.until('the new text', () => p.rows().some((one) => one.includes('계좌 안내')));
        holds('the computer has it', (await get('/v1/quick/texts')).texts.some((one: any) => one.name === '계좌 안내' && one.text === '입금은 월말에요'), 'not there');
        await p.button('«우리 집 주소» 고치기'); await p.fill(1, '이사했어요', 'quick.edit'); await p.send('quick.edit'); await p.until('the changed text', () => p.words().includes('이사했어요'));
        await p.button('«계좌 안내» 지우기'); await p.button('정말 지우기'); await p.until('it is gone', () => !p.words().includes('계좌 안내'));
        await p.button('«주문 번호 A-1207» 지우기'); await p.button('정말 지우기'); await p.until('the copied thing is gone', () => !p.words().includes('A-1207'));
        want('the texts at the end', (await get('/v1/quick/texts')).texts.map((one: any) => [one.word, one.text]).sort(), [['insa', '{{ask:이름}} 님, {{date}} 에 봬요. {{ask:이름}} 님만 오세요.'], ['juso', '이사했어요']]);
        want('the copied things at the end', (await get('/v1/quick/copied')).entries.map((one: any) => one.id), ['c1']);
      });

      await withPhonePage({ baseUrl: gate, headers, search: '?only=texts' }, async (p) => {
        await p.until('one part alone', () => p.rows().length === 2); holds('only the texts', !p.words().includes('물어보기') && !p.words().includes('복사한 것'), p.words());
      });

      await withPhonePage({ baseUrl: gate, headers }, async (p) => {
        await p.until('the page', () => p.rows().length > 0); await p.button('고치기'); await p.button('복사한 글 그만 모으기'); await p.until('asks whether to delete', () => p.words().includes('지금까지 것도 지울까요?')); await p.button('남겨 두기'); await p.until('it stopped', () => !p.words().includes('지금까지 것도 지울까요?') && !p.words().includes('그만 모으기')); await p.button('다 고쳤어요');
        holds('it is offered again', p.has('quick.collect'), p.words()); want('the computer stopped too', (await get('/v1/quick/copied')).enabled, false);
      });

      w.stop(); stopped = true;
      await withPhonePage({ baseUrl: gate, headers }, async (p) => {
        await p.until('a computer that is not there is said', () => p.has('quick.away')); const said = p.words();
        holds('it says so, with a way on, and shows no empty list', said.includes('컴퓨터에 닿지 않아요') && said.includes('다시 시도') && !p.has('quick.empty') && !p.has('quick.list'), said);
      });
      return { ok: true } as const;
    } catch (error) { return simWorldFailure(error instanceof Wrong ? error.message : error instanceof Error ? error.stack ?? error.message : String(error), id);
    } finally { endActions(); brain.mockRestore(); if (!stopped) w.stop(); end(); }
  },
}];
