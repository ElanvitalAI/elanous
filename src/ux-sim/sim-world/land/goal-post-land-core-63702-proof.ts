import { join } from 'node:path';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { instantAppsPolicy } from '../../../instant-apps/abilities.js';
import { handleMyApps } from '../../../app-card/routes.js';
import type { AppCardSources } from '../../../app-card/list.js';
import type { SimWorldScenario } from '../types.js';
import baseline from './goal-post-land-core-63702-baseline.json';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-63702-PROOF',
  title: 'Save button edits remain previews',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'save-button');
    const store = createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy());
    const original = '<html><body><button>저장</button></body></html>';
    const blue = '<html><body><button style="color:blue">저장</button></body></html>';
    if (!store.save('booking', 'Booking', original).ok) throw new Error('fixture save failed');
    const generated: Array<{ sentence: string; page: string }> = [];
    const sources: AppCardSources = {
      root, changePage: async input => { generated.push(input); return blue; },
      host: { slugs: [], getManifest: () => undefined }, lifecycles: () => [],
      versions: () => ({ list: () => [], get: () => null, checkpoint: () => { throw new Error('unexpected checkpoint'); }, close: () => {} }),
    };
    const request = (sentence: string) => handleMyApps(new Request('http://localhost/v1/my-apps/change', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sentence, appName: 'booking' }),
    }), sources);
    const ui = await request('저장 버튼을 파란색으로 바꿔 줘');
    const uiBody = await ui.json() as { result?: { status?: string } };
    const data = await request('이제 예약을 저장해 줘');
    const dataBody = await data.json() as { result?: { status?: string; need?: string } };
    const cases = [
      { sentence: '저장 버튼을 파란색으로 바꿔 줘', code: 201, status: 'preview-created', need: undefined },
      { sentence: 'Change Booking to use a blue header', code: 201, status: 'preview-created', need: undefined },
      { sentence: '저장 버튼으로 예약을 저장해 줘', code: 409, status: 'needs-grow-confirmation', need: 'stored-data' },
      { sentence: 'Store bookings in the app', code: 409, status: 'needs-grow-confirmation', need: 'stored-data' },
      { sentence: '예약을 보관해 줘', code: 409, status: 'needs-grow-confirmation', need: 'stored-data' },
      { sentence: 'Run a background job every night', code: 409, status: 'needs-grow-confirmation', need: 'background-job' },
      { sentence: '예약 저장과 정기 작업을 추가해 줘', code: 409, status: 'needs-grow-confirmation', need: 'background-job' },
    ] as const;
    const mismatches: string[] = [];
    for (const sample of cases) {
      const response = await request(sample.sentence);
      const body = await response.json() as { result?: { status?: string; need?: string } };
      if (response.status !== sample.code || body.result?.status !== sample.status || body.result?.need !== sample.need) {
        mismatches.push(JSON.stringify({ sentence: sample.sentence, code: response.status, result: body.result?.status, need: body.result?.need }));
      }
    }
    // Captured from the real route with grow.ts identical to origin/main, before the fix.
    const originalFailure = baseline.cases.filter(row => row.sentence === '저장 버튼을 파란색으로 바꿔 줘');
    const unchanged = baseline.cases.filter(row => row.sentence !== '저장 버튼을 파란색으로 바꿔 줘');
    const baselineDifferences: string[] = [];
    for (const previous of unchanged) {
      const response = await request(previous.sentence);
      const body = await response.json() as { result?: { status?: string; need?: string }; error?: string };
      const actual = { sentence: previous.sentence, code: response.status, status: body.result?.status ?? null, need: body.result?.need ?? null, error: body.error ?? null };
      if (JSON.stringify(actual) !== JSON.stringify(previous)) baselineDifferences.push(JSON.stringify({ previous, actual }));
    }
    const empty = await request('   ');
    const emptyBody = await empty.json() as { error?: string };
    const ok = originalFailure.length === 1 && originalFailure[0]?.code === 409
      && originalFailure[0]?.status === 'needs-grow-confirmation' && originalFailure[0]?.need === 'stored-data'
      && unchanged.length === 20 && baselineDifferences.length === 0
      && ui.status === 201 && uiBody.result?.status === 'preview-created'
      && generated[0]?.sentence === '저장 버튼을 파란색으로 바꿔 줘'
      && generated[0]?.page === '<html><body><button>저장</button></body></html>'
      && store.page('booking', 2) === blue && store.page('booking') === original
      && data.status === 409 && dataBody.result?.status === 'needs-grow-confirmation'
      && dataBody.result?.need === 'stored-data'
      && mismatches.length === 0 && empty.status === 400 && emptyBody.error === 'sentence-required';
    ctx.recorder.event('save-button-route', { uiStatus: ui.status, uiResult: uiBody.result?.status, dataStatus: data.status, dataResult: dataBody.result?.status, mismatches, emptyStatus: empty.status });
    return ok ? { ok: true } : { ok: false, reason: 'save button route mismatch', diff: JSON.stringify({ uiStatus: ui.status, uiResult: uiBody.result?.status, dataStatus: data.status, dataResult: dataBody.result?.status, need: dataBody.result?.need, mismatches, baselineDifferences, originalFailure, emptyStatus: empty.status, emptyError: emptyBody.error }) };
  },
}];
