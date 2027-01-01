import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { world } from './LIVE-EYES-TALK';
import { simWorldScenarios } from './LIVE-EYES-HEARD-FIRST';
import { runSimWorldPackInProcess } from '../kernel';
import type { SimWorldScenarioContext } from '../types';

for (const seed of [1, 2, 3]) test(`LIVE-EYES-HEARD-FIRST seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'heard-scene-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot, seed, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30000);

test('ordinary Korean payment, mailing and deletion phrases wait for explicit approval', async () => {
  const root = mkdtempSync(join(tmpdir(), 'heard-first-'));
  const fixtures = ['계산해 줘', '편지 부쳐 줘', '이 파일 버려 줘'].map((sentence, i) => ({ sentence, w: world(join(root, String(i))) }));
  const talks = await Promise.all(fixtures.map(({ w }) => w.press()));
  try {
    for (let i = 0; i < fixtures.length; i++) {
      const { w, sentence } = fixtures[i]!;
      w.service({ type: 'session.started' });
      w.service({ type: 'session.input_transcript.delta', delta: sentence });
      w.service({ type: 'session.delegation.created', delegation: { id: String(i), target: 'client' } });
    }
    await wait(3000);
    for (let i = 0; i < fixtures.length; i++) {
      expect(talks[i]!.view().job?.state).toBe('needs-press');
      expect(fixtures[i]!.w.asked).toEqual([]);
    }
  } finally { for (const talk of talks) talk.end(); await wait(20); rmSync(root, { recursive: true, force: true }); }
});

test('microphone activity holds a pending job without a transcript', async () => {
  const root = mkdtempSync(join(tmpdir(), 'heard-first-'));
  const w = world(root);
  const talk = await w.press();
  try {
    await wait(100); w.service({ type: 'session.started' });
    w.service({ type: 'session.input_transcript.delta', delta: '표를 만들어 줘' });
    w.service({ type: 'session.delegation.created', delegation: { id: 'd1', target: 'client' } });
    await wait(650); w.levels.person = 0.2;
    await wait(2200);
    expect(talk.view().job?.state).toBe('correcting');
    expect(w.asked).toEqual([]);
  } finally { talk.end(); await wait(20); rmSync(root, { recursive: true, force: true }); }
});

test('the desktop pack loads the scene through the SimKit kernel', async () => {
  const root = mkdtempSync(join(tmpdir(), 'heard-pack-'));
  try {
    const result = await runSimWorldPackInProcess({ world: 'desktop', only: 'LIVE-EYES-HEARD-FIRST', seed: 1, engine: 'legacy', packRoot: join(process.cwd(), 'src/ux-sim/worlds'), expectFile: join(process.cwd(), 'src/ux-sim/worlds/expect/desktop/LIVE-EYES-HEARD-FIRST.json'), expectBaseFile: null, runDir: root });
    expect(result.rows.map((row) => [row.scenario, row.actual, row.verdict])).toEqual([['LIVE-EYES-HEARD-FIRST', 'pass', 'pass']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)); // wait-reason: exercise the actual deadline and event delivery

test('spoken correction replaces the displayed pending sentence', async () => {
  const root = mkdtempSync(join(tmpdir(), 'heard-first-'));
  const w = world(root);
  const talk = await w.press();
  try {
    await wait(100);
    w.service({ type: 'session.started' });
    w.service({ type: 'session.input_transcript.delta', delta: '표를 지워 줘' });
    w.service({ type: 'session.delegation.created', delegation: { id: 'd1', target: 'client' } });
    await wait(700);
    w.service({ type: 'session.input_transcript.delta', delta: '표를 지어 줘' });
    expect(talk.view().job?.sentence).toBe('표를 지어 줘');
    await wait(2900);
    expect(w.asked.map((job) => job.sentence)).toEqual(['표를 지어 줘']);
  } finally { talk.end(); rmSync(root, { recursive: true, force: true }); }
}, 10000);
