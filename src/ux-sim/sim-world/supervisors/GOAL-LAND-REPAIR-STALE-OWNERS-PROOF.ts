import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { MINUTE_MS } from '../../../kit/kpi/index.js';
import type { SimWorldScenario } from '../types.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { liveWorkNextContext } from '../../../kit/work-pull/board-walk-live.js';
import { loadPullPolicy } from '../../../kit/work-pull/policy.js';
import { createBody, liveDeps } from '../../../loop-agent/bodies/hand-steward.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { writerLeaseSilenceMin, acquireLease, cellWriterLeasePath, fileLeaseStore } from '../../../nexus/cell-writer-lease.js';
import { addItem, listChecklist, swapOwnerIf } from '../../../release-loop/checklist.js';
import { workNext } from '../../../steward/space/work-next.js';
import { buildWorkerCensus } from '../../../worker/census.js';
import { hsWorld } from './flow.js';

const id = 'GOAL-LAND-REPAIR-STALE-OWNERS-PROOF';
const { fixtures: fixture } = parse(readFileSync(new URL(
  `../../worlds/packs/supervisors/${id}.yaml`, import.meta.url), 'utf8')) as {
  fixtures: { version: string; pr: number; stepMs: number };
};
const { version, stepMs } = fixture;

export function ownerBoard(root: string, owners: string[]) {
  const policy = loadPullPolicy();
  const grace = (policy.absentOwnerGraceMin ?? policy.writerLeaseMin) * MINUTE_MS;
  owners.forEach((owner, i) => addItem(version, {
    id: `LAND-REPAIR-${i + 1}`, title: 'Repair', owner, doneCriterion: 'Proof passes',
  }));
  const start = Date.now();
  const card = loadCard('dsp');
  // Rebuild the body, census, work-pull context and memory from disk on every tick.
  async function tick(now: number, fault?: 'prs' | 'hands') {
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    const live = liveDeps(root, card, { workNextContext: ms => liveWorkNextContext(ms, {
      readOpenPrs: () => {
        if (fault === 'prs') throw new Error('snapshot unavailable');
        return [{ number: fixture.pr, headRefOid: 'abc', headRefName: 'HAND-02/topic', body: '칸: LAND-REPAIR-2',
          isDraft: true, updatedAt: new Date(ms).toISOString() }];
      },
    }) });
    const body = createBody({ stateRoot: root, card }, {
      ...hsWorld({}).deps, staleOwners: live.staleOwners!,
      readCells: () => ({ version, cells: listChecklist(version).items.map(c => ({ ...c, paths: [] })) }),
      readHands: () => [{ seat: 'HAND-03', state: 'working' }],
      readCensus: () => buildWorkerCensus({
        now, discovery: null, registry: [], policy: null, census: null,
        sourceErrors: fault === 'hands' ? ['liveHandPool: unavailable'] : [],
        hands: [{ seat: 'HAND-03', home: root, state: 'working' }] }),
    });
    return tickAgent(card, body, { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null }, new Date(now));
  }
  const board = () => listChecklist(version);
  const releases = () => board().history.filter(r => r.reason === 'owner-dead-lease');
  const lease = (nowMs: number) => acquireLease(fileLeaseStore(cellWriterLeasePath(root)), {
    version, cell: 'LAND-REPAIR-1', seat: 'HAND-01', worktree: root, head: 'abc', nowMs,
  });
  return { start, tick, grace, board, releases, lease, policy, stepMs };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'DSP releases an absent repair owner once after lease expiry and work next claims the cell',
  async run({ universeRoot, recorder }) {
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(universeRoot);
    try {
      const { start, tick, grace, board, releases, lease, policy } =
        ownerBoard(universeRoot, ['HAND-01', 'HAND-02', 'HAND-03']);
      await tick(start);
      await tick(start + grace, 'hands');
      const recovered = start + grace + stepMs;
      await tick(recovered);
      await tick(recovered + grace);
      const before = releases().length;
      const leasedAt = recovered + grace + stepMs;
      const acquired = lease(leasedAt).ok;
      await tick(leasedAt);
      const held = board().items[0]?.owner;
      const expired = leasedAt + writerLeaseSilenceMin() * MINUTE_MS + stepMs;
      await tick(expired);
      const owners = board().items.map(cell => cell.owner);
      const now = expired + stepMs;
      await tick(now);
      const rows = releases().map(({ id, from, to, field }) => ({ id, from, to, field }));
      const result = workNext('HAND-04', {
        now: () => now, version, cells: () => board().items, policy: () => policy,
        scopeOf: () => 'OP', lastActiveMs: seat => seat === 'HAND-03' ? now : undefined, isJudge: () => false,
        prProtected: cell => cell.id === 'LAND-REPAIR-2',
        swap: (id, input) => swapOwnerIf(version, id, input),
      }, { handPull: true });
      const claimed = board().items[0]?.owner;
      const pass = before === 0 && acquired && held === 'HAND-01'
        && owners[0] === undefined && owners[1] === 'HAND-02' && owners[2] === 'HAND-03'
        && rows.length === 1 && rows[0]?.id === 'LAND-REPAIR-1' && rows[0].from === 'HAND-01'
        && rows[0].to === null && rows[0].field === 'claim'
        && result.code === 0 && result.cell?.id === 'LAND-REPAIR-1' && claimed === 'HAND-04';
      const evidence = { before, acquired, held, owners, rows, claimed, code: result.code };
      recorder.event('done-when', { cell: id, pass, ...evidence });
      return pass ? { ok: true } : { ok: false, diff: JSON.stringify(evidence) };
    } finally {
      if (previous) setElanousConfigDir(previous, source);
      else resetElanousConfigDir();
    }
  },
}];
