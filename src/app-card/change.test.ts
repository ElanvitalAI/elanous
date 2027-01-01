import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { changeAppFromSentence, resolveAppForChange, type AppChangeBuildInput } from './change.js';
import type { AppCard } from './card.js';

const app = (id: string, title: string, liveVersion = 'v7'): AppCard => ({
  id, title, kind: 'site', state: 'live', liveVersion, address: `https://${id}.example.test`, previewAddress: null,
  runtimeLocation: 'this computer', changedAt: '2026-12-29T00:00:00.000Z', availableActions: [], versionCount: 1,
});

const booking = app('booking', 'Booking app');
const other = app('billing', 'Booking app billing');

function deps(root: string, seen: AppChangeBuildInput[] = []) {
  return {
    root,
    buildPreview(input: AppChangeBuildInput) {
      seen.push(input);
      return {
        previewVersionId: 'v8-preview', previewFingerprint: 'a'.repeat(64),
        previewUrl: 'https://preview.local/booking/v8-preview',
        touchedDocuments: ['src/booking.ts', 'docs/booking.md'], changedQuestionIds: ['who-can-book'],
      };
    },
  };
}

describe('app-card sentence changes', () => {
  test('refuses to claim a preview when no builder is available', async () => {
    const root = mkdtempSync(join(tmpdir(), 'app-change-no-builder-'));
    await expect(changeAppFromSentence({ sentence: 'Change the booking schedule', projectAppIds: ['booking'] }, [booking], { root }))
      .rejects.toThrow('App preview builder is unavailable');
  });

  test('uses the project app, creates preview only, records as-built documents, and repeats only affected questions', async () => {
    const root = mkdtempSync(join(tmpdir(), 'app-change-'));
    const seen: AppChangeBuildInput[] = [];
    const result = await changeAppFromSentence({ sentence: '예약을 30분 단위로 바꿔 줘', projectId: 'booking-project', projectAppIds: ['booking'], liveDataFingerprint: 'live-data-v7' }, [booking, other], deps(root, seen));
    expect(result.status).toBe('preview-created');
    if (result.status !== 'preview-created') return;
    expect(result.app.previewAddress).toBe('https://preview.local/booking/v8-preview');
    expect(result.app.state).toBe('preview');
    expect(result.session.status).toBe('previewing');
    expect(result.session.baseVersionId).toBe('v7');
    expect(result.touchedDocuments).toEqual(['src/booking.ts', 'docs/booking.md']);
    expect(result.questionsToRepeat).toEqual(['who-can-book']);
    expect(result.liveVersion).toBe('v7');
    expect(result.liveDataFingerprint).toBe('live-data-v7');
    expect(seen).toHaveLength(1);
    const asBuilt = JSON.parse(readFileSync(result.asBuiltFile, 'utf8')) as Record<string, unknown>;
    expect(asBuilt.liveVersion).toBe('v7');
    expect(asBuilt.previewVersionId).toBe('v8-preview');
    expect(asBuilt.touchedDocuments).toEqual(['src/booking.ts', 'docs/booking.md']);

    const repeated = await changeAppFromSentence({ sentence: '예약을 30분 단위로 바꿔 줘', projectId: 'booking-project', projectAppIds: ['booking'] }, [booking, other], deps(root, seen));
    expect(repeated.status).toBe('preview-created');
    expect(seen).toHaveLength(1);
    if (repeated.status === 'preview-created') expect(repeated.session.changeId).toBe(result.session.changeId);
  });

  test('a corrupt change record fails rather than rebuilding or reporting success', async () => {
    const root = mkdtempSync(join(tmpdir(), 'app-change-corrupt-'));
    const seen: AppChangeBuildInput[] = [];
    const request = { sentence: 'Change Booking app schedule', projectAppIds: ['booking'] };
    const initial = await changeAppFromSentence(request, [booking], deps(root, seen));
    if (initial.status !== 'preview-created') throw new Error('expected preview');
    writeFileSync(initial.asBuiltFile, '{ broken json');
    await expect(changeAppFromSentence(request, [booking], deps(root, seen))).rejects.toThrow();
    expect(seen).toHaveLength(1);
  });

  test('concurrent identical requests build once and return the same preview', async () => {
    const root = mkdtempSync(join(tmpdir(), 'app-change-concurrent-'));
    let builds = 0;
    const buildPreview = async () => {
      builds += 1;
      await Bun.sleep(50);
      return { previewVersionId: `v${builds}`, previewFingerprint: 'b'.repeat(64), previewUrl: `https://preview.local/v${builds}`, touchedDocuments: [] };
    };
    const request = { sentence: 'Change Booking app schedule', projectAppIds: ['booking'] };
    const results = await Promise.all([
      changeAppFromSentence(request, [booking], { root, buildPreview }),
      changeAppFromSentence(request, [booking], { root, buildPreview }),
    ]);
    expect(builds).toBe(1);
    expect(results[0]?.status).toBe('preview-created');
    expect(results[1]?.status).toBe('preview-created');
    if (results[0].status !== 'preview-created' || results[1].status !== 'preview-created') throw new Error('expected previews');
    expect(results[0].app.previewAddress).toBe('https://preview.local/v1');
    expect(results[1].app.previewAddress).toBe('https://preview.local/v1');
    expect(results[0].session.changeId).toBe(results[1].session.changeId);
  });

  test('does not build when two apps are possible', async () => {
    const root = mkdtempSync(join(tmpdir(), 'app-change-'));
    let builds = 0;
    const result = await changeAppFromSentence({ sentence: 'change the booking schedule', projectAppIds: ['booking', 'billing'] }, [booking, other], {
      root, buildPreview: () => { builds += 1; return { previewVersionId: 'v8', previewFingerprint: 'b'.repeat(64), previewUrl: 'https://preview.local/v8', touchedDocuments: [] }; },
    });
    expect(result.status).toBe('needs-app-choice');
    if (result.status === 'needs-app-choice') expect(result.options.map(item => item.id)).toEqual(['booking', 'billing']);
    expect(builds).toBe(0);
  });

  test('asks whether to create or change when no app matches', () => {
    const result = resolveAppForChange({ sentence: 'change the calendar', projectAppIds: [] }, [booking]);
    expect('status' in result ? result.status : 'matched-app').toBe('no-app-match');
  });
});
