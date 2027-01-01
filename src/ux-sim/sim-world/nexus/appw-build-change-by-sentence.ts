import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { changeAppFromSentence } from '../../../app-card/change.js';
import type { AppCard } from '../../../app-card/card.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const app = (id: string, title: string): AppCard => ({
  id, title, kind: 'site', state: 'live', liveVersion: 'v1', address: `https://${id}.example.test`, previewAddress: null,
  runtimeLocation: 'this computer', changedAt: '2026-12-29T00:00:00.000Z', availableActions: [], versionCount: 1,
});

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const booking = app('booking', 'Booking app');
  const billing = app('billing', 'Booking app billing');
  const failures: string[] = [];
  const check = (label: string, expected: unknown, observed: unknown, ok: boolean) => {
    if (!ok) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
  };
  let builds = 0;
  let missingBuilder = 'resolved';
  try {
    await changeAppFromSentence({ sentence: 'Change the booking schedule', projectAppIds: ['booking'] }, [booking], { root: join(ctx.universeRoot, 'no-builder') });
  } catch (error) {
    missingBuilder = error instanceof Error ? error.message : 'unknown';
  }
  check('missing builder does not claim success', 'App preview builder is unavailable', missingBuilder, missingBuilder === 'App preview builder is unavailable');
  const root = join(ctx.universeRoot, 'app-change-scene');
  const buildPreview = () => {
    builds += 1;
    return { previewVersionId: 'v2-preview', previewFingerprint: 'c'.repeat(64), previewUrl: 'https://preview.local/booking/v2-preview', touchedDocuments: ['src/booking.ts'], changedQuestionIds: ['booking-audience'] };
  };
  const projectAppIds = process.env.SIM_APPW_BUILD_CHANGE_MUTATE === '1' ? ['booking', 'billing'] : ['booking'];
  const changed = await changeAppFromSentence({ sentence: '예약을 30분 단위로 바꿔 줘', projectId: 'booking-project', projectAppIds }, [booking, billing], { root, buildPreview });
  check('C1 preview result', 'preview-created', changed.status, changed.status === 'preview-created');
  if (changed.status === 'preview-created') {
    const asBuilt = JSON.parse(readFileSync(changed.asBuiltFile, 'utf8')) as Record<string, unknown>;
    check('C1 identified app', 'booking', changed.app.id, changed.app.id === 'booking');
    check('C1 preview URL on app card', 'https://preview.local/booking/v2-preview', changed.app.previewAddress, changed.app.previewAddress === 'https://preview.local/booking/v2-preview');
    check('C1 live version preserved', 'v1', changed.liveVersion, changed.liveVersion === 'v1');
    check('C1 live data preserved', true, changed.liveDataFingerprint === asBuilt.liveDataFingerprint, changed.liveDataFingerprint === asBuilt.liveDataFingerprint);
    check('C1 as-built touched document', ['src/booking.ts'], asBuilt.touchedDocuments, JSON.stringify(asBuilt.touchedDocuments) === JSON.stringify(['src/booking.ts']));
    check('C1 only affected question repeats', ['booking-audience'], changed.questionsToRepeat, JSON.stringify(changed.questionsToRepeat) === JSON.stringify(['booking-audience']));
  }
  check('U1 one project app builds once', 1, builds, builds === 1);

  let ambiguousBuilds = 0;
  const ambiguous = await changeAppFromSentence({ sentence: 'change the booking schedule', projectAppIds: ['booking', 'billing'] }, [booking, billing], {
    root: join(ctx.universeRoot, 'ambiguous'), buildPreview: () => { ambiguousBuilds += 1; return { previewVersionId: 'never', previewFingerprint: 'd'.repeat(64), previewUrl: 'https://preview.local/never', touchedDocuments: [] }; },
  });
  check('E1 asks before ambiguous build', 'needs-app-choice', ambiguous.status, ambiguous.status === 'needs-app-choice');
  check('E1 no build before answer', 0, ambiguousBuilds, ambiguousBuilds === 0);
  if (ambiguous.status === 'needs-app-choice') check('E1 names both apps', true, ambiguous.prompt, ambiguous.prompt.includes('Booking app') && ambiguous.prompt.includes('Booking app billing'));

  const unmatched = await changeAppFromSentence({ sentence: 'change the calendar', projectAppIds: [] }, [booking, billing], { root: join(ctx.universeRoot, 'unmatched') });
  check('unmatched asks create or choose', 'no-app-match', unmatched.status, unmatched.status === 'no-app-match');
  ctx.recorder.event('app-build.change-by-sentence', { changed: changed.status, ambiguous: ambiguous.status, unmatched: unmatched.status, builds, ambiguousBuilds });
  return failures.length ? { ok: false, reason: 'APPW-BUILD-CHANGE-BY-SENTENCE evidence', diff: failures.join(' | ') } : { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPW-BUILD-CHANGE-BY-SENTENCE',
  title: 'Existing app sentence opens a preview version without touching live data',
  run,
}];
