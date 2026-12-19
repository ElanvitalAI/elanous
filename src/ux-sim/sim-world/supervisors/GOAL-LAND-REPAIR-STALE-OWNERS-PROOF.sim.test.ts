import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { liveWorkNextContext } from '../../../kit/work-pull/board-walk-live.js';
import { loadPullPolicy } from '../../../kit/work-pull/policy.js';
import { createBody, liveDeps } from '../../../loop-agent/bodies/hand-steward.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { acquireLease, cellWriterLeasePath, fileLeaseStore } from '../../../nexus/cell-writer-lease.js';
import { addItem, listChecklist, swapOwnerIf } from '../../../release-loop/checklist.js';
import { workNext } from '../../../steward/space/work-next.js';
import { buildWorkerCensus } from '../../../worker/census.js';
import { hsWorld } from './flow.js';

const version = '9.9.9';
const policy = loadPullPolicy();
const grace = policy.absentOwnerGraceMin! * 60_000;
let root: string;
afterEach(() => { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); });

function scene(owners: string[]) {
  root = mkdtempSync(join('/tmp', 'stale-owners-'));
  setElanousConfigDir(root);
  owners.forEach((owner, i) => addItem(version, {
    id: `LAND-REPAIR-${i + 1}`, title: 'Repair', owner, doneCriterion: 'Proof passes',
  }));
  const start = Date.now();
  const card = loadCard('dsp');
  // Rebuild the body, census, work-pull context and memory from disk on every tick.
  async function tick(now: number, fault = false) {
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    const live = liveDeps(root, card, { workNextContext: ms => liveWorkNextContext(ms, {
      readOpenPrs: () => {
        if (fault) throw new Error('snapshot unavailable');
        return [{ number: 91, headRefOid: 'abc', headRefName: 'HAND-02/topic', body: '칸: LAND-REPAIR-2',
          isDraft: true, updatedAt: new Date(ms).toISOString() }];
      },
    }) });
    const body = createBody({ stateRoot: root, card }, {
      ...hsWorld({}).deps, staleOwners: live.staleOwners!,
      readCells: () => ({ version, cells: listChecklist(version).items.map(c => ({ ...c, paths: [] })) }),
      readHands: () => [{ seat: 'HAND-03', state: 'working' }],
      readCensus: () => buildWorkerCensus({ now, discovery: null, registry: [], policy: null, census: null,
        hands: [{ seat: 'HAND-03', home: root, state: 'working' }] }),
    });
    return tickAgent(card, body, { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null }, new Date(now));
  }
  return { start, tick };
}

const board = () => listChecklist(version);
const releases = () => board().history.filter(r => r.reason === 'owner-dead-lease');

test('DSP releases only the absent hand without a fresh PR, once across restarts, then frozen work next can claim', async () => {
  const { start, tick } = scene(['HAND-01', 'HAND-02', 'HAND-03']);
  await tick(start);
  await tick(start + grace);
  expect(releases()).toHaveLength(0);
  await tick(start + grace + 1);
  expect(board().items.map(c => c.owner)).toEqual([undefined, 'HAND-02', 'HAND-03']);
  await tick(start + grace * 2);
  expect(releases()).toMatchObject([{ id: 'LAND-REPAIR-1', from: 'HAND-01', to: null, field: 'claim' }]);
  const result = workNext('HAND-04', {
    now: () => start + grace * 2, version, cells: () => board().items, policy: () => policy,
    scopeOf: () => 'OP', lastActiveMs: seat => seat === 'HAND-03' ? start + grace * 2 : undefined, isJudge: () => false,
    prProtected: cell => cell.id === 'LAND-REPAIR-2',
    claimFreeze: () => ({ on: true, repairLanes: ['LAND-REPAIR-*'], adoptDraftPrs: true, line: 'freeze' }),
    swap: (id, input) => swapOwnerIf(version, id, input),
  }, { handPull: true });
  expect(result).toMatchObject({ code: 0, cell: { id: 'LAND-REPAIR-1' } });
  expect(board().items[0]?.owner).toBe('HAND-04');
}, 30_000);

test('unknown PRs defer release and a live lease or coordinator keeps ownership', async () => {
  const { start, tick } = scene(['HAND-01', 'OP', 'DIRECTOR', 'TC']);
  await tick(start);
  const now = start + grace + 1;
  await tick(now, true);
  expect(releases()).toHaveLength(0);
  acquireLease(fileLeaseStore(cellWriterLeasePath(root)), {
    version, cell: 'LAND-REPAIR-1', seat: 'HAND-01', worktree: root, head: 'abc', nowMs: now,
  });
  await tick(now + 1);
  expect(board().items.map(c => c.owner)).toEqual(['HAND-01', 'OP', 'DIRECTOR', 'TC']);
}, 30_000);
