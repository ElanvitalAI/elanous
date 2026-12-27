// supervisors/BOTTLENECK-DOCTOR-MISSES-GREEN-BACKLOG
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writePregateReceipt } from '../receipt/index.js';
import { foldStageTable } from '../stage-capacity/index.js';
import { loadStageCapacity } from '../stage-capacity/live.js';
import { capacityCandidate, decide, draft } from './index.js';
import { loadDoctor, observe } from './live.js';

const config = loadDoctor();
const now = Date.parse('2026-12-20T05:15:00+09:00');
const capacity = foldStageTable({
  claimable: 200, handsWorking: 1, handsLive: 22, idleWithWork: 0, submitsPerHour: 4,
  pregateGreensPerHour: 4, pregateRedsPerHour: 0, pregateWaiting: 0, pregateRoom: 3,
  reviewRequestsPerHour: 4, reviewResultsPerHour: 4, trainTakenPerHour: 7, landsPerHour: 7,
  window: { taken: 200, landed: 160, reviewResults: 240, reviewPassed: 120, pregateDone: 300, pregateGreen: 180, prsEnded: 100, prsLanded: 85, submits: 360, handsWorkingMean: 18 },
  reviewers: [],
}, config.targets.landsPerHour, loadStageCapacity(), now);

async function diagnose(count: number) {
  const root = mkdtempSync(join(tmpdir(), 'doctor-green-'));
  try {
    const io = { idle: async () => ({ idleWithWork: [], stalledHolders: [] }), jobKindZeroSuccess: async () => [],
      greenOutsideQueue: async () => count, env: { ...process.env, LAND_TRAIN_QUEUE: join(root, 'queue') } };
    const facts = { ...await observe(root, now, config, io), capacity };
    expect(capacityCandidate(facts)?.cause_key).toBe('stage-capacity:hands');
    const { policy, risk, targets, owners } = config;
    return draft(decide(facts, policy, risk, targets, owners).candidates[0], now, policy);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('24 GREEN outside the queue outrank short hands', async () => {
  expect(await diagnose(24)).toMatchObject({ stage: 'land', cause_key: 'train-green-backlog', owner: 'TRAIN-MANAGER', verify: 'green_outside_queue<=10' });
});
test('below and at the limit the hands diagnosis stands', async () => {
  for (const count of [9, 10]) expect((await diagnose(count))?.cause_key).toBe('stage-capacity:hands');
});

test('partial ports run the status child with the requested state queue and configured receipts', async () => {
  const home = mkdtempSync(join(tmpdir(), 'doctor-green-roots-'));
  try {
    const head = 'a'.repeat(40);
    const dir = join(home, 'green');
    writePregateReceipt(join(dir, `42-${head.slice(0, 12)}-fixture`), { pr: 42, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
    const gh = join(home, 'gh');
    writeFileSync(gh, `#!/bin/sh\ncase "$*" in *"pr list"*) echo '[]';; *) echo '{"head":{"sha":"${head}"},"state":"open","draft":false}';; esac\n`, { mode: 0o755 });
    for (const queued of [true, false]) {
      const root = join(home, String(queued));
      const train = join(root, 'land-graph', 'train');
      mkdirSync(train, { recursive: true });
      writeFileSync(join(train, 'hq-lane.queue'), queued ? '42|fixture\n' : '');
      const facts = await observe(root, Date.now(), config, {
        idle: async () => null, jobKindZeroSuccess: async () => [],
        env: { HOME: home, PATH: `${home}:${process.env.PATH}`, GH_REPO: 'fixture/fixture', LAND_GRAPH_GH: gh,
          ELANOUS_PREGATE_GREEN_DIR: dir, LAND_TRAIN_QUEUE: '', LAND_TRAIN_REPO: home },
      });
      expect(facts.probes?.green_outside_queue?.ok).toBe(true);
      expect(facts.metrics.green_outside_queue).toBe(queued ? 0 : 1);
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
}, 20_000);
