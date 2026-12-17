// RTCU-WEAVE-PLAY-NODE — ▶ Play of a screen-action weave replays a recorded brain through the real computer-use adapter.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { assumptionsPath, handleWeavePlay } from '../../nexus/api/weave-play-api.js';
import { WEAVE_PLAY_ROUTES } from '../../nexus/api/weave-play-wire.js';
import { playWeave } from './play.js';
import { parseScreenRecordings, PLAN_PREVIEW_LABEL, SCREEN_ACTION_CONTRACT } from './screen-recording.js';

const FIX = join(import.meta.dir, 'fixtures');
const yaml = readFileSync(join(FIX, 'weave-screen-action.yaml'), 'utf8');
const recordings = parseScreenRecordings(readFileSync(join(FIX, 'weave-screen-action.screen.json'), 'utf8'));
const roots: string[] = [];
const fresh = () => { const r = mkdtempSync(join(tmpdir(), 'weave-screen-')); roots.push(r); return r; };
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
const screen = (o: { contract?: string }) => o.contract === SCREEN_ACTION_CONTRACT;

describe('screen-action Play', () => {
  test('recorded brain → command lines ⊕ frame thumbnails as plan preview · 0원 · freefall_act 0', async () => {
    const out = await playWeave({ yaml, root: fresh(), screenRecordings: recordings });
    if (!out.ok) throw new Error(out.error);
    expect(out.play.status).toBe('done');
    expect(out.play.costUsd).toBe(0);
    expect(out.play.llmCalls.live).toBe(0);
    expect(out.detail.screenInputs).toBe(0);
    const outputs = out.play.outputs.filter(screen);
    expect(outputs.every(o => o.title.includes(PLAN_PREVIEW_LABEL))).toBe(true);
    expect(outputs.filter(o => o.kind === 'terminal').map(o => o.body)).toEqual(recordings.slice(0, 2).map(r => r.lines.join('\n')));
    expect(outputs.filter(o => o.kind === 'design').map(o => o.body)).toEqual(recordings.slice(0, 2).map(r => `data:image/jpeg;base64,${r.frames[0]}`));
    expect(out.detail.calls.filter(c => c.key === SCREEN_ACTION_CONTRACT).map(c => c.answer)).toEqual(['replay', 'replay']);
  });

  test('no recording → pending (needs-human) · no plan', async () => {
    const out = await playWeave({ yaml, root: fresh() });
    if (!out.ok) throw new Error(out.error);
    expect(out.play.status).toBe('needs-human');
    expect(out.play.outputs.filter(screen).map(o => [o.kind, JSON.parse(o.body).badge])).toEqual([['json', 'pending']]);
  });

  test('partial Play from the second node · live target_app swap replays the other recording', async () => {
    const partial = await playWeave({ yaml, root: fresh(), screenRecordings: recordings, from: 'note-save' });
    if (!partial.ok) throw new Error(partial.error);
    expect([...new Set(partial.play.outputs.filter(screen).map(o => o.node))]).toEqual(['note-save']);
    const browser = recordings.find(r => r.targetApp === 'FixtureBrowser')!;
    const swapped = await playWeave({ yaml, root: fresh(), screenRecordings: recordings, set: '브라우저', assumptions: {
      apiVersion: 'elanous.dev/simkit-assumptions/v1', graph: 'weave-screen-action', default: '브라우저',
      sets: [{ name: '브라우저', vars: { 'open-settings': { target_app: browser.targetApp } } }] } });
    if (!swapped.ok) throw new Error(swapped.error);
    expect(swapped.play.outputs.find(o => o.node === 'open-settings' && o.kind === 'terminal')?.body).toBe(browser.lines.join('\n'));
  });

  test('live is refused · a recording with injected input or a non-dry-run mode is refused, never replayed', async () => {
    expect((await playWeave({ yaml, root: fresh(), screenRecordings: recordings, universe: 'live' })).ok).toBe(false);
    const tampered = recordings.map(r => r.targetApp === 'FixtureSettings' ? { ...r, inputsInjected: 1 } : r);
    const out = await playWeave({ yaml, root: fresh(), screenRecordings: tampered });
    if (!out.ok) throw new Error(out.error);
    expect(out.play.status).toBe('failed');
    expect(out.play.outputs.filter(screen).map(o => JSON.parse(o.body).badge)).toEqual(['refused']);
    const drive = await playWeave({ yaml, root: fresh(), screenRecordings: recordings.map(r => ({ ...r, mode: 'drive' })) });
    if (!drive.ok) throw new Error(drive.error);
    expect(drive.play.status).toBe('failed');
  });

  test('a malformed recordings sidecar is refused', () => {
    expect(() => parseScreenRecordings('{}')).toThrow('expected a JSON list');
    expect(() => parseScreenRecordings('[{"id":"x"}]')).toThrow('recordings[0]');
  });

  test('the daemon Play door reads the stored recordings sidecar (<store>/play/<graph>.screen.json)', async () => {
    const root = fresh();
    const graphId = 'weave-screen-action';
    const post = async () => (await handleWeavePlay('POST', WEAVE_PLAY_ROUTES.play(graphId),
      new Request('http://daemon/x', { method: 'POST', body: JSON.stringify({ yaml }) }), { root })).json() as Promise<{ ok: boolean; play?: { status: string } }>;
    expect((await post()).play?.status).toBe('needs-human');
    const sidecar = join(dirname(assumptionsPath(graphId, { root })), `${graphId}.screen.json`);
    mkdirSync(dirname(sidecar), { recursive: true });
    writeFileSync(sidecar, readFileSync(join(FIX, 'weave-screen-action.screen.json'), 'utf8'));
    expect((await post()).play?.status).toBe('done');
  });
});
