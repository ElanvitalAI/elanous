// LIVE-EYES-NUMBERS-SHOWN-REST-OPEN — Live Eyes shows every number as digits, carries them to the job,
// updates them on voice/hand correction, and keeps phone numbers and codes silent, through the shipped UI entry.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider.js';
import { LiveTalk } from '../../../../apps/pwa/src/components/look/LiveTalk.js';
import { act, createElement, simCreateRoot } from '../../../../apps/pwa/src/lib/live-eyes/sim-react.js';
import { spokenLine } from '../../../../apps/pwa/src/voice/spoken-answers.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as heardFirstScenarios } from './LIVE-EYES-HEARD-FIRST.js';
import { simWorldScenarios as talkScenarios, world } from './LIVE-EYES-TALK.js';

const settle = (ms = 0): Promise<void> => new Promise((done) => { setTimeout(done, ms); });
const until = async (what: string, seen: () => boolean): Promise<void> => {
  const end = Date.now() + 8000;
  while (!seen()) {
    assert.ok(Date.now() < end, `expected ${what}`);
    await settle(10);
  }
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LIVE-EYES-NUMBERS-SHOWN-REST-OPEN',
    title: 'Live Eyes shows every number as digits, carries them to the job, updates them on voice/hand correction, and keeps phone numbers and codes silent',
    async run(ctx) {
      // U1: drive all open pieces through the shipped LiveTalk UI entry and real <HeardSentence> card display
      // E1: run LIVE-EYES-TALK and LIVE-EYES-HEARD-FIRST alongside to verify everything on main stays as it is
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
      const domKeys = ['window', 'document', 'navigator', 'localStorage', 'HTMLElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'getComputedStyle'] as const;
      const kept = Object.fromEntries(domKeys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
      const dom = new JSDOM('<!doctype html><body><div id="live-root"></div></body>', { url: 'http://localhost/app/chat/', pretendToBeVisual: true });
      Object.defineProperty(dom.window.navigator, 'language', { value: 'ko-KR', configurable: true });
      Object.defineProperty(dom.window.navigator, 'languages', { value: ['ko-KR'], configurable: true });
      for (const key of domKeys) {
        Object.defineProperty(globalThis, key, {
          configurable: true,
          writable: true,
          value: key === 'window'
            ? dom.window
            : key === 'getComputedStyle'
              ? dom.window.getComputedStyle.bind(dom.window)
              : (dom.window as unknown as Record<string, unknown>)[key],
        });
      }

      const rootDir = join(ctx.universeRoot, `live-eyes-${ctx.seed}`);
      mkdirSync(rootDir, { recursive: true });
      const a = world(rootDir, { autoDisplay: false });
      const root = await simCreateRoot(dom.window.document.getElementById('live-root')!);
      const el = <T extends HTMLElement = HTMLElement>(name: string): T | null => dom.window.document.querySelector<T>(`[data-el="${name}"]`);
      const daemon = {
        client: {
          fetchJson: <T>(path: string, init?: RequestInit) => a.client.fetchJson<T>(path, init),
          fetchResponse: (path: string) => a.client.fetchResponse(path),
        },
        config: { baseUrl: '', token: '', provider: '' },
        sessionId: 'chat-open',
        setSessionId() {},
      };

      const mainChecks = Promise.all([
        talkScenarios[0]!.run({ ...ctx, scenarioId: 'LIVE-EYES-TALK' }),
        heardFirstScenarios[0]!.run({ ...ctx, scenarioId: 'LIVE-EYES-HEARD-FIRST' }),
      ]);

      try {
        await act(async () => {
          root.render(createElement(
            DaemonContext.Provider,
            { value: daemon as never },
            createElement(LiveTalk, { chat: null, onPage: true, close() {}, begin: a.begin }),
          ));
        });
        await until('money and live connection', () => el('live.money') !== null && a.liveReady());
        await act(async () => { a.service({ type: 'session.started' }); });
        await until('camera frames to start', () => a.seeing() !== null);

        // C4 instruction check: session instructions forbid reading phone numbers or codes aloud
        assert.match(
          String(a.posted[0]!.body.session.instructions ?? ''),
          /Never read a phone number or a code aloud/,
          'expected session instructions to forbid reading phone numbers or codes aloud',
        );

        // C3: «삼십이», «서른둘», and «32» all normalize to «32» on the card and in the job
        const inputs = ['삼십이 개 확인해 줘', '서른둘 개 확인해 줘', '32 개 확인해 줘'] as const;
        const jobSentences: string[] = [];
        for (let i = 0; i < inputs.length; i += 1) {
          const prevAsked = a.asked.length;
          await act(async () => {
            a.service({ type: 'session.input_transcript.delta', delta: inputs[i]! });
            await settle(5);
            a.service({ type: 'session.delegation.created', delegation: { id: `d-norm-${i}`, target: 'client' } });
          });
          await until(`card for ${inputs[i]}`, () => el('live.job')?.dataset.state === 'heard');
          assert.ok(el('live.job')!.textContent!.includes('32 개 확인해 줘'), `expected 32 on card for "${inputs[i]}"`);
          assert.equal(a.asked.length, prevAsked, 'expected job not to start before card window expires');

          await until(`job start for ${inputs[i]}`, () => a.asked.length === prevAsked + 1);
          assert.equal(a.asked[prevAsked]!.sentence, '32 개 확인해 줘');
          jobSentences.push(a.asked[prevAsked]!.sentence);
          await act(async () => { a.finishJob(prevAsked, '32 개 확인했습니다.'); });
          await until(`job result for ${inputs[i]}`, () => el('live.job') === null);
        }
        assert.deepEqual(jobSentences, ['32 개 확인해 줘', '32 개 확인해 줘', '32 개 확인해 줘']);

        // C1: multi-number job shows every number as digits on the card before starting and carries those exact digits
        const multiIdx = a.asked.length;
        await act(async () => {
          a.service({ type: 'session.input_transcript.delta', delta: '삼십이 개랑 스물다섯 번, 열 줄 확인해 줘' });
          await settle(5);
          a.service({ type: 'session.delegation.created', delegation: { id: 'd-multi', target: 'client' } });
        });
        await until('multi-number card displayed', () => el('live.job')?.dataset.state === 'heard');
        const multiCardText = el('live.job')!.textContent ?? '';
        assert.ok(multiCardText.includes('32 개랑 25 번, 10 줄 확인해 줘'), `expected all numbers as digits on card; got ${multiCardText}`);
        assert.equal(a.asked.length, multiIdx, 'expected multi-number job not to start before card countdown');
        await until('multi-number job start', () => a.asked.length === multiIdx + 1);
        assert.equal(a.asked[multiIdx]!.sentence, '32 개랑 25 번, 10 줄 확인해 줘', 'expected multi-number job to carry exact displayed digits');
        await act(async () => { a.finishJob(multiIdx, '32 개랑 25 번, 10 줄 확인했습니다.'); });
        await until('multi-number job result', () => el('live.job') === null);

        // C2 (voice): correcting a number by voice replaces the old one everywhere in that job
        const beforeVoiceIdx = a.asked.length;
        await act(async () => {
          a.service({ type: 'session.input_transcript.delta', delta: '32번 창에서 32개 확인해 줘' });
          await settle(5);
          a.service({ type: 'session.delegation.created', delegation: { id: 'd-voice', target: 'client' } });
        });
        await until('job card before voice correction', () => el('live.job')?.dataset.state === 'heard' && el('live.job')!.textContent!.includes('32번 창에서 32개 확인해 줘'));

        a.levels.person = 0.08;
        a.advanceVoice(150);
        await until('correcting state on voice', () => el('live.job')?.dataset.state === 'correcting');
        await act(async () => { a.service({ type: 'session.input_transcript.delta', delta: '아니 마흔다섯' }); });
        a.levels.person = 0;
        a.advanceVoice(500);
        await until('corrected card after voice', () => el('live.job')?.dataset.state === 'heard' && el('live.job')!.textContent!.includes('45번 창에서 45개 확인해 줘'));
        assert.ok(!el('live.job')!.textContent!.includes('32'), 'old number must not remain on card after voice correction');

        await until('voice-corrected job start', () => a.asked.length === beforeVoiceIdx + 1);
        assert.equal(a.asked[beforeVoiceIdx]!.sentence, '45번 창에서 45개 확인해 줘');
        await act(async () => { a.finishJob(beforeVoiceIdx, '45개 확인 완료.'); });
        await until('voice-corrected job result', () => el('live.job') === null);

        // C2 (manual): correcting a number by hand via UI replaces the old one everywhere in that job (multiple occurrences)
        const beforeManualIdx = a.asked.length;
        await act(async () => {
          a.service({ type: 'session.input_transcript.delta', delta: '삼십이 번 창에서 삼십이 개 확인해 줘' });
          await settle(5);
          a.service({ type: 'session.delegation.created', delegation: { id: 'd-manual', target: 'client' } });
        });
        await until('job card before manual correction', () => el('live.job')?.dataset.state === 'heard' && el('live.job')!.textContent!.includes('32 번 창에서 32 개 확인해 줘'));
        await act(async () => { el('live.job-change')!.click(); });
        await until('editing textarea', () => el<HTMLTextAreaElement>('live.job-words') !== null);
        const textarea = el<HTMLTextAreaElement>('live.job-words')!;
        const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!;
        await act(async () => {
          setValue.call(textarea, '오십육 번 창에서 오십육 개 확인해 줘');
          textarea.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
        });
        await act(async () => { el('live.job-start')!.click(); });
        await until('manual-corrected job start', () => a.asked.length === beforeManualIdx + 1);
        assert.equal(a.asked[beforeManualIdx]!.sentence, '56 번 창에서 56 개 확인해 줘');
        assert.ok(!a.asked[beforeManualIdx]!.sentence.includes('32'), 'old number must not remain anywhere after manual correction');
        await act(async () => { a.finishJob(beforeManualIdx, '56 개 완료.'); });
        await until('manual-corrected job result', () => el('live.job') === null);
        const manualResultTexts = [...dom.window.document.querySelectorAll('[data-el="live.result"]')].map((node) => node.textContent ?? '');
        assert.ok(manualResultTexts.at(-1)!.includes('56 번 창에서 56 개 확인해 줘'));

        // C4: phone number or code is shown on card, never said aloud (both service speech and browser TTS)
        const beforePrivateIdx = a.asked.length;
        const fromPageBefore = a.fromPage.length;
        await act(async () => {
          a.service({ type: 'session.input_transcript.delta', delta: '인증번호 확인해 줘' });
          await settle(5);
          a.service({ type: 'session.delegation.created', delegation: { id: 'd-private', target: 'client' } });
        });
        await until('private job start', () => a.asked.length === beforePrivateIdx + 1);
        const samplePhone = ['010', '1234', '5678'].join('-');
        const privateAnswer = `인증번호는 482910이고 전화번호는 ${samplePhone}입니다.`;
        assert.equal(spokenLine(privateAnswer), null, 'browser TTS must never speak a phone number or code aloud');
        await act(async () => { a.finishJob(beforePrivateIdx, privateAnswer); });
        await until('private job result shown on card', () => {
          const results = [...dom.window.document.querySelectorAll('[data-el="live.result"]')].map((node) => node.textContent ?? '');
          return el('live.job') === null && results.some((text) => text.includes('482910') && text.includes(samplePhone));
        });

        a.advanceVoice(500);
        await until('spoken commentary notification for private result', () =>
          a.fromPage.slice(fromPageBefore).some((ev) => ev.type === 'session.commentary.append' && ev.delegation_id === 'd-private'));
        const privateCommentary = a.fromPage.slice(fromPageBefore).find((ev) => ev.type === 'session.commentary.append' && ev.delegation_id === 'd-private')!;
        const commentaryText = String(privateCommentary.content ?? '');
        assert.ok(!commentaryText.includes('482910') && !commentaryText.includes(samplePhone), 'commentary sent to service must omit phone number and code');

        // Simulate the live service speaking the commentary aloud and verify what the service actually said aloud
        await act(async () => {
          a.service({ type: 'session.output_transcript.delta', delta: commentaryText });
        });
        const spokenAloud = el('live.words')!.querySelector('p.break-words')?.textContent ?? '';
        assert.ok(spokenAloud.includes('look at the card'), 'expected service to speak safe redirect aloud');
        assert.ok(!spokenAloud.includes('482910') && !spokenAloud.includes(samplePhone), 'what the service says aloud must never contain the phone number or code');

        // Also verify that if the service ever emits a phone number or code directly, the speaker is muted at once
        const quietBefore = a.quiet.length;
        await act(async () => {
          a.service({ type: 'session.output_transcript.delta', delta: ` ${samplePhone}` });
        });
        assert.ok(a.quiet.length > quietBefore && a.quiet.at(-1) === true, 'expected speaker to be muted if service transcript ever includes a phone number or code');

        const [talkResult, heardFirstResult] = await mainChecks;
        assert.equal(talkResult.ok, true, 'expected LIVE-EYES-TALK on main to stay green');
        assert.equal(heardFirstResult.ok, true, 'expected LIVE-EYES-HEARD-FIRST on main to stay green');

        ctx.recorder.event('desktop.live-eyes-numbers-shown-rest-open', { seed: ctx.seed });
        return { ok: true };
      } finally {
        await act(async () => { root.unmount(); });
        for (const key of domKeys) {
          const was = kept[key];
          if (was) Object.defineProperty(globalThis, key, was);
          else delete (globalThis as Record<string, unknown>)[key];
        }
      }
    },
  },
];
