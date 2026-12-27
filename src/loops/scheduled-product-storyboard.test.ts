import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shots } from '../kit/atelier-storyboard/shotlist.js';
import { runProductStoryboardWorker, tickProductStoryboards, type ProductStoryboardDevices } from './scheduled-product-storyboard.js';
import { fixtureProductLimit } from './scheduled-product-limit.fixture.js';
import { connection } from '../../apps/desktop/src/atelier-storyboard/storyboard-engines.js';
import { memoryKeyStore } from '../kit/provider-pick/key-store.js';
import { loadProviderPickPolicy } from '../kit/provider-pick/model.js';
import { oldFormText } from '../graph-v2/graph-document.js';

const photoFile = join(import.meta.dir, '../../graphs/atelier-storyboard/scheduled-photo.yaml');
const photoGraph = oldFormText(readFileSync(photoFile, 'utf8'), photoFile);   // a copy in a test's own root is not ours

test('exhausted photos wait unregistered and resume next day in content order', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scheduled-wait-'));
  try {
    const folder = join(root, 'photos'); mkdirSync(folder);
    mkdirSync(join(root, 'graphs/policies'), { recursive: true });
    mkdirSync(join(root, 'graphs/atelier-storyboard'), { recursive: true });
    const state = join(root, 'state'); mkdirSync(state, { mode: 0o700 });
    writeFileSync(join(root, 'graphs/policies/atelier-storyboard.yaml'), `product_photo_folder: ${folder}\nscheduled_budget_usd: 2\nscheduled_daily_budget_usd: 2\n`);
    writeFileSync(join(root, 'graphs/atelier-storyboard/scheduled-photo.yaml'), photoGraph);
    writeFileSync(join(root, 'graphs/atelier-storyboard/recipes.yaml'), '{}\n');
    writeFileSync(join(folder, 'a.png'), 'first'); writeFileSync(join(folder, 'b.png'), 'second');
    writeFileSync(join(folder, 'c.png'), 'second');
    fixtureProductLimit(state, 'owner'); fixtureProductLimit(state, 'owner', 2, 'day');
    let day = new Date(2026, 0, 1, 12); let calls = 0; let drafts = 0;
    const messages: string[] = [];
    const devices: ProductStoryboardDevices = {
      ownerId: '111', now: () => day,
      prepareBoard: board => { for (const shot of shots(board)) shot.pick.est_usd = 0.1; },
      connection: () => connection(memoryKeyStore({ [loadProviderPickPolicy().capabilities.video.providers[0].keyRef!]: 'fixture' }), {
        spawnCli: async () => null,
        engine: source => ({ kind: source === 'own-key' ? 'apiKey' as const : 'subscription' as const, durations: [4, 5, 10, 15], imageToVideo: async () => { calls++; return { ok: false as const, reason: 'provider-rejected', cost_usd: 2 }; } }),
      }),
      render: async () => ({ outcome: 'ok' as const, master: 'fake', subtitles: 'fake' }),
      message: async (text: string) => { messages.push(text); }, draft: async () => { drafts++; },
    };
    await tickProductStoryboards(root, state, devices);
    expect(drafts).toBe(1); expect(calls).toBe(1);
    expect(messages.filter(m => m.includes('waiting until tomorrow'))).toEqual(['1 photo waiting until tomorrow.']);
    await tickProductStoryboards(root, state, devices);
    expect(drafts).toBe(1); expect(calls).toBe(1);
    expect(messages.filter(m => m.includes('waiting until tomorrow'))).toHaveLength(1);
    day = new Date(2026, 0, 2, 12);
    await tickProductStoryboards(root, state, devices);
    expect(drafts).toBe(2); expect(calls).toBe(2);
    await tickProductStoryboards(root, state, devices);
    expect(drafts).toBe(2); expect(calls).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('one worker holds the state folder while rendering and the lock releases afterwards', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scheduled-worker-'));
  let release!: () => void;
  let started!: () => void;
  const rendering = new Promise<void>(resolve => { started = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  try {
    const folder = join(root, 'photos'); mkdirSync(folder);
    mkdirSync(join(root, 'graphs/policies'), { recursive: true });
    mkdirSync(join(root, 'graphs/atelier-storyboard'), { recursive: true });
    writeFileSync(join(root, 'graphs/policies/atelier-storyboard.yaml'), `product_photo_folder: ${folder}\nscheduled_budget_usd: null\n`);
    writeFileSync(join(root, 'graphs/atelier-storyboard/scheduled-photo.yaml'), photoGraph);
    writeFileSync(join(root, 'graphs/atelier-storyboard/recipes.yaml'), '{}\n');
    writeFileSync(join(folder, 'photo.png'), 'photo');
    const devices: ProductStoryboardDevices = {
      message: async () => {}, draft: async () => {},
      render: async () => { started(); await gate; return { outcome: 'ok' as const, master: 'fake', subtitles: 'fake' }; },
    };
    const first = runProductStoryboardWorker(root, join(root, 'state'), devices);
    await rendering;
    expect(await runProductStoryboardWorker(root, join(root, 'state'), devices)).toBe(false);
    release();
    expect(await first).toBe(true);
    expect(await runProductStoryboardWorker(root, join(root, 'state'), devices)).toBe(true);
  } finally { release(); rmSync(root, { recursive: true, force: true }); }
});

for (const limit of [null, 2]) test(`photo tick starts one private storyboard with limit ${limit}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'scheduled-product-'));
  try {
    const folder = join(root, 'photos'); mkdirSync(folder);
    mkdirSync(join(root, 'graphs/policies'), { recursive: true });
    mkdirSync(join(root, 'graphs/atelier-storyboard'), { recursive: true });
    writeFileSync(join(root, 'graphs/policies/atelier-storyboard.yaml'), `product_photo_folder: ${folder}\nscheduled_budget_usd: ${limit}\nscheduled_daily_budget_usd: ${limit}\n`);
    writeFileSync(join(root, 'graphs/atelier-storyboard/scheduled-photo.yaml'), photoGraph);
    writeFileSync(join(root, 'graphs/atelier-storyboard/recipes.yaml'), '{}\n');
    writeFileSync(join(folder, 'photo.png'), 'fake photo');
    if (limit !== null) {
      fixtureProductLimit(join(root, 'state'), 'owner');
      fixtureProductLimit(join(root, 'state'), 'owner', limit, 'day');
    }
    const messages: string[] = []; const drafts: string[] = []; let calls = 0; let durations: number[] = [];
    const devices: ProductStoryboardDevices = {
      ownerId: '111',
      prepareBoard: board => { for (const shot of shots(board)) shot.pick.est_usd = 0.1; },
      runner: async () => { calls++; return { reason: 'failed' }; },
      render: async project => { durations = project.shots.map(shot => shot.duration); return { outcome: 'ok' as const, master: 'fake.mp4', subtitles: 'fake.srt' }; },
      message: async text => { messages.push(text); }, draft: async (_file, caption) => { drafts.push(caption); },
    };
    const first = await tickProductStoryboards(root, join(root, 'state'), devices);
    expect(first[0]?.state?.status).toBe('done');
    await tickProductStoryboards(root, join(root, 'state'), devices);
    expect(drafts).toHaveLength(1);
    expect(messages).toHaveLength(2);
    expect(calls).toBe(limit === null ? 0 : durations.length * 2);
    expect(durations.reduce((a, b) => a + b, 0)).toBe(15);
    expect(drafts[0]).toContain('Still image:');
    expect(messages[0]).toContain(limit === null ? 'No paid shots: per-film limit not confirmed' : '$0.00 of $2.00');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
