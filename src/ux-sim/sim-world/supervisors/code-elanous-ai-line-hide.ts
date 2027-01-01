// Real desktop renderer and HTML, with only its Electron bridge replaced by a synthetic device.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CODE-ELANOUS-AI-LINE-HIDE',
  title: 'Practice success hides code retry advice',
  async run(ctx) {
    const base = join(import.meta.dir, '../../../../apps/desktop/src/credit-redeem');
    const build = await Bun.build({ entrypoints: [join(base, 'renderer.ts')], target: 'browser', format: 'iife', outdir: join(ctx.universeRoot, 'bundle') });
    assert.ok(build.success, String(build.logs));
    const script = await build.outputs[0]!.text();
    const expected = {
      en: {
        complete: 'Practice in Codex✓ WorkshopYour code is set up for Codex. Do the practice in the Codex desktop app.Codex · ✓ connectedModel · ✓ example/model3D tool · ✓ readyFully quit Codex and open it again so it reads the new settings.DisconnectOpen PavilionOpen Codex',
        incomplete: 'Practice in Codex✓ WorkshopYour code is set up for Codex. Do the practice in the Codex desktop app.Codex · ✗ not connected3D tool · ✗ not addedFully quit Codex and open it again so it reads the new settings.DisconnectOpen PavilionOpen Codex',
        error: 'Could not preview the code. Try again.',
      },
      ko: {
        complete: 'Codex 에서 실습하기✓ Workshop코드가 Codex 에 연결됐어요. 실습은 Codex 데스크톱 앱에서 하세요.Codex · ✓ 연결됨모델 · ✓ example/model3D 도구 · ✓ 준비됨Codex 를 완전히 종료한 뒤 다시 열어야 새 설정을 읽어요.연결 해제파빌리온 열기Codex 열기',
        incomplete: 'Codex 에서 실습하기✓ Workshop코드가 Codex 에 연결됐어요. 실습은 Codex 데스크톱 앱에서 하세요.Codex · ✗ 연결 안 됨3D 도구 · ✗ 추가 안 됨Codex 를 완전히 종료한 뒤 다시 열어야 새 설정을 읽어요.연결 해제파빌리온 열기Codex 열기',
        error: 'Could not preview the code. Try again.',
      },
    } as const;
    for (const locale of ['en', 'ko'] as const) {
      for (const state of ['complete', 'incomplete', 'null', 'reject'] as const) {
        const dom = new JSDOM(readFileSync(join(base, 'grant-screen.html'), 'utf8'), { runScripts: 'outside-only' });
        try {
          Object.defineProperty(dom.window.navigator, 'language', { value: locale });
          let deliver: ((link: unknown) => Promise<void>) | undefined;
          const calls: string[] = [];
          Object.assign(dom.window, { elanousGrant: {
            onGrantLink: (cb: typeof deliver) => { deliver = cb; },
            practiceStatus: async (code: string) => {
              calls.push(code);
              if (state === 'reject') throw new Error('synthetic status failure');
              if (state === 'null') return null;
              return { connected: state === 'complete', provider: state === 'complete', model: state === 'complete' ? 'example/model' : null, tool3d: state === 'complete', until: null, from: 'Workshop' };
            },
          } });
          dom.window.eval(script);
          assert.ok(deliver, 'real renderer registered the code-applied event');
          // Repeat the real event, including the stale pending state seen after setup/chat has opened.
          for (let n = 0; n < 2; n++) {
            await deliver({ code: 'synthetic', practice: { pending: ['elanous-ai'] } });
            const card = dom.window.document.getElementById('card')!;
            const visible = card.textContent!;
            ctx.recorder.event('practice.rendered', { locale, state, visible });
            if (state === 'complete') {
              // Whole visible card is pinned: an extra retry line cannot hide behind different wording.
              assert.equal(visible, expected[locale].complete);
              assert.equal(card.querySelectorAll('.jobs').length, 3);
            } else if (state === 'incomplete') {
              assert.equal(visible, expected[locale].incomplete);
              assert.equal(card.querySelectorAll('.jobs').length, 2);
            } else {
              assert.ok(visible.includes(expected[locale].error));
              assert.equal(card.querySelector('.offer'), null);
            }
          }
          assert.deepEqual(calls, ['synthetic', 'synthetic']);
        } finally { dom.window.close(); }
      }
    }
    return { ok: true };
  },
}];
