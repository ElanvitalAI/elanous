import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simCli } from '../../in-process-cli.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const EXPECT = join(PACK_ROOT, 'expect/judge/supersede-44660.json');
const SCENE_ID = 'SUPERSEDE-44660';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

test('registered scene runs in the isolated tree CLI', async () => {
  const root = mkdtempSync(join(tmpdir(), 'supersede-cli-'));
  dirs.push(root);
  const runId = 'supersede-44660';
  const result = await simCli(['--config-dir', root, 'sim', 'world', 'run', 'judge', '--only', SCENE_ID, '--engine', 'both', '--seed', '1', '--run-id', runId],
    { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['sim', 'world', 'run']] });
  expect(result.exitCode, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`).toBe(0);
  const summary = JSON.parse(readFileSync(join(root, 'sim-world', runId, 'summary.json'), 'utf8'));
  expect(summary.ok).toBe(true);
  expect(summary.scenarios.map((row: { verdict: string }) => row.verdict)).toEqual(['pass', 'pass']);
  const sceneRoot = join(root, 'sim-world', runId, '.universe', `${SCENE_ID}@legacy`);
  const logs = await simCli(['--config-dir', root, 'logs', '--test', '--category', 'loop-agent.review-loop', '--json'],
    { mode: 'spawn', cwd: sceneRoot, stateRoot: join(sceneRoot, '.elanous-test'), configRoot: root, allowPaths: [['logs']] });
  expect(logs.exitCode, logs.stderr).toBe(0);
  expect(logs.stdout).toContain('waiver-card');
  expect(logs.stdout).toContain('already-posted');
  expect(logs.stdout).toContain('reason');
  expect(logs.stdout).toContain('await waiver decision or reviewer recovery');
  console.log(`ISOLATED LOG: ${logs.stdout.split('\n').find(line => line.includes('already-posted'))}`);
}, 120_000);

describe('SUPERSEDE-44660', () => {
  test('SUPERSEDE-44660 passes on both engines with replay equality', async () => {
    const runRoot = mkdtempSync(join(tmpdir(), 'goal-elan-gap-review-loop-waiver-'));
    dirs.push(runRoot);
    for (const seed of [1, 2, 3]) {
      const out = await runSimWorldPackInProcess({
        world: 'judge',
        only: SCENE_ID,
        seed,
        engine: 'both',
        packRoot: PACK_ROOT,
        expectFile: EXPECT,
        expectBaseFile: null,
        runDir: join(runRoot, `s${seed}`),
      });
      const byEngine = new Map(out.rows.map((r) => [r.engine, `${r.actual}:${r.verdict}`]));
      expect(byEngine.get('legacy'), JSON.stringify(out.rows)).toBe('pass:pass');
      expect(byEngine.get('graph'), JSON.stringify(out.rows)).toBe('pass:pass');
      expect(byEngine.get('graph'), JSON.stringify(out.rows)).toBe(byEngine.get('legacy'));
      const replay = await runSimWorldPackInProcess({
        world: 'judge', only: SCENE_ID, seed, engine: 'both', packRoot: PACK_ROOT,
        expectFile: EXPECT, expectBaseFile: null, runDir: join(runRoot, `s${seed}-replay`),
      });
      for (const row of out.rows) {
        const replayRow = replay.rows.find(r => r.engine === row.engine);
        expect(replayRow?.verdict, JSON.stringify(replay.rows)).toBe('pass');
        const sceneEvent = (dir: string) => readFileSync(join(dir, 'events.jsonl'), 'utf8')
          .trim().split('\n').map(line => JSON.parse(line))
          .filter(event => event.kind === 'review-loop.waiver-card');
        const events = sceneEvent(row.dir);
        expect(events).toHaveLength(1);
        expect(sceneEvent(replayRow!.dir), `replay mismatch: seed=${seed} engine=${row.engine}`).toEqual(events);
      }
    }
  });
});
