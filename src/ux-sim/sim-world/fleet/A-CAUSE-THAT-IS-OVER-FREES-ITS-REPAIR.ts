// A-CAUSE-THAT-IS-OVER-FREES-ITS-REPAIR — a repair that waits for the goal of a cause outside its pull request goes on as soon as
// that cause is over, and is told how it ended: mended (also long ago), shown right (a scene only, nothing repaired), or not repaired
// (closed). A cause with product files in an open pull request, a guarded cause, and an unread open list keep the repair waiting.
// World: the real read node over the real checklist ledger · GitHub = the open list and the state of one pull request.
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { loadFleetConductorPolicy, nodeRead, SHOWN_RIGHT, type ConductorDeps, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { repairCellContract } from '../../../land-graph/repair-cell.js';
import { addItem, listChecklist } from '../../../release-loop/checklist.js';
import { crossVersionStatusMap } from '../../../release-loop/feature-store.js';
import type { SimWorldScenario } from '../types.js';

const V = '9.9.22';
// one repair behind each kind of cause
const LANDED = 'LAND-REPAIR-801', SHOWN = 'LAND-REPAIR-802', CLOSED = 'LAND-REPAIR-803', STANDS = 'LAND-REPAIR-804', GUARDED = 'LAND-REPAIR-805', TAKEN_OVER = 'LAND-REPAIR-806';
const cause = (repair: string) => `CAUSE-ELSEWHERE-OF-${repair.slice(-3)}`;
const PR = { [LANDED]: 911, [SHOWN]: 912, [CLOSED]: 913, [STANDS]: 914, [GUARDED]: 915, [TAKEN_OVER]: 916 } as const;
const SUCCESSOR = 920, NAMED_BUT_OPEN = 921;
const FILE: Record<string, string> = { [LANDED]: 'src/browser-world/labels.ts', [SHOWN]: 'src/skills/overflow.ts', [CLOSED]: 'src/works/open-list.ts', [STANDS]: 'src/agent/registry.ts', [GUARDED]: 'src/secret/store.ts', [TAKEN_OVER]: 'src/turn-capsule/wording.ts' };
const scene = (name: string) => [`src/ux-sim/sim-world/supervisors/${name}.ts`, `src/ux-sim/worlds/packs/supervisors/${name}.yaml`, `src/ux-sim/worlds/expect/supervisors/${name}.json`];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-CAUSE-THAT-IS-OVER-FREES-ITS-REPAIR', title: 'A repair goes on when the cause it waits for is over, and is told how it ended',
  async run(ctx) {
    const root = ctx.universeRoot, prev = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    try {
      addItem(V, { id: 'A-CELL-THAT-STANDS', title: 'a cell that stands here', priority: 'P1', doneCriterion: 'done' });
      const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
      // GitHub as the conductor reads it: the open list (read or not), and the state of one pull request that is not on it
      let listRead = false;
      const askedOne = new Map<number, number>();
      const open = [
        { number: PR[SHOWN], files: scene('cause-of-802-shown').map(path => ({ path })) },
        { number: PR[STANDS], files: [{ path: FILE[STANDS]! }, ...scene('cause-of-804').map(path => ({ path }))] },
        { number: PR[GUARDED], files: scene('cause-of-805-shown').map(path => ({ path })) },
      ];
      const finished: Record<number, string> = { [PR[LANDED]]: 'MERGED', [PR[CLOSED]]: 'CLOSED', [PR[TAKEN_OVER]]: 'CLOSED', [SUCCESSOR]: 'MERGED', [NAMED_BUT_OPEN]: 'OPEN' };
      // the last comments of the two closed pull requests (made-up words, read as data): one was closed because its work landed by
      // another pull request; the other names a pull request too, but that one is not on main
      const comments: Record<number, string[]> = { [PR[TAKEN_OVER]]: ['looked at it', `closed: the same work is on main by #${SUCCESSOR}`], [PR[CLOSED]]: [`not taken; see also #${NAMED_BUT_OPEN}`] };
      const ports = {
        boards: () => [V], throughput: () => ({ lands: 9, target: 30 }), boardSet: () => true, boardList: () => listChecklist(V).items, boardPredecessors: () => true,
        cellAdd: () => 'exists', mergedPrs: () => new Set<number>(), openPrs: () => (listRead ? open : []), openPrsStrict: () => (listRead ? { prs: open, fetchedAt: 0 } : null),
        brain: async () => null, hosts: () => ['sim-host'], preemptible: () => true, accountPin: () => ({ account: null, why: 'sim' }), launch: () => ({ ok: true, detail: 'ok' }), readBatch: () => null,
        pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prReady: () => false, mail: () => true,
        prLastComments: (pr: number) => comments[pr] ?? [],
        prView: (pr: number) => { askedOne.set(pr, (askedOne.get(pr) ?? 0) + 1); return finished[pr] ? { state: finished[pr] } : null; },
        crossStatus: () => crossVersionStatusMap(), mainSubjectsRead: () => [] as string[],
      } as unknown as ConductorPorts;
      const now = new Date();
      const deps = (): ConductorDeps => ({ dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' });
      const ledger = () => JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as Ledger;
      const read = async () => { rmSync(join(dir, 'conductor.lock'), { force: true }); await nodeRead(deps()); return ledger(); };
      const events = () => { try { return readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>); } catch { return []; } };

      // Five repairs wait, each for the goal of a cause outside its pull request. Each cause goal has a pull request.
      const repairs = [LANDED, SHOWN, CLOSED, STANDS, GUARDED, TAKEN_OVER];
      const row = (id: string, more: Record<string, unknown>) => ({ id, version: V, world: 'land', priority: 'P0', title: id, done: 'd', route: 'goal', at: now.toISOString(), attempts: 0, triedHosts: [], ...more });
      const goals: Record<string, unknown> = {}, prereqs: Record<string, unknown> = {};
      for (const id of repairs) {
        goals[id] = row(id, { kind: 'land-repair', status: 'failed', why: `waits for ${cause(id)}: the cause is in ${FILE[id]}`, causesWaited: [cause(id)],
          goal: `${id} — repair the PR\n\nTask: x\n\n## CONTRACT\n\`\`\`yaml\n${stringify(repairCellContract(id, Number(id.slice(-3)), 'pregate-red', 'd'))}\`\`\`\n` });
        goals[cause(id)] = row(cause(id), { kind: 'implement', status: 'done', why: 'small cell — one capsule', pr: PR[id as keyof typeof PR] });
        prereqs[id] = { version: V, at: now.toISOString(), names: [cause(id)], unregistered: [cause(id)], elsewhere: true };
      }
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches: {}, pregates: {}, goals, prereqs }));

      // The open list was not read: nothing is concluded from «not on the list», and GitHub is not asked.
      let l = await read();
      assert.deepEqual(repairs.map(id => l.goals[id]?.status), ['failed', 'failed', 'failed', 'failed', 'failed', 'failed'], 'a repair went on though the open list was not read');
      assert.deepEqual(Object.values(PR).filter(pr => askedOne.has(pr)), [], 'GitHub was asked about a cause pull request though the open list was not read');

      // The list is read. The hold door asks GitHub about the two pull requests that left the list; its answers are read in the
      // same round or the next one.
      listRead = true;
      l = await read();
      if ([LANDED, CLOSED, TAKEN_OVER].some(id => l.goals[id]?.status === 'failed')) l = await read();
      const said = (id: string) => String(l.goals[id]?.goal ?? ''), status = (id: string) => l.goals[id]?.status;
      // mended, also long ago: neither the recent merges nor main's recent commits name #911, GitHub does
      assert.equal(status(LANDED), 'verified', 'a repair still waits for a cause that landed');
      assert.ok(said(LANDED).includes(`is mended on main (${cause(LANDED)}, landed as #911)`) && said(LANDED).includes('Merge main into the branch first'), said(LANDED));
      // shown right: a scene only
      assert.equal(status(SHOWN), 'verified', 'a repair still waits for a cause that was shown right');
      assert.ok(said(SHOWN).includes('found main right on this point: #912 adds a scene and repairs nothing') && said(SHOWN).includes("look for the cause in this pull request's own files"), said(SHOWN));
      assert.equal(l.goals[cause(SHOWN)]?.why, SHOWN_RIGHT, 'the cause goal does not say that it was shown right');
      // not repaired: closed, and never called «shown right»
      assert.equal(status(CLOSED), 'verified', 'a repair still waits for a cause whose pull request was closed');
      assert.ok(said(CLOSED).includes('ended without a repair: #913 was closed. Nothing changed on main for it') && !said(CLOSED).includes('found main right'), said(CLOSED));
      assert.notEqual(l.goals[cause(CLOSED)]?.why, SHOWN_RIGHT, 'a closed cause is called «shown right»');
      // closed because its work is on main by another pull request: mended, with that number
      assert.equal(status(TAKEN_OVER), 'verified', 'a repair still waits for a cause whose work landed by another pull request');
      assert.ok(said(TAKEN_OVER).includes(`is mended on main (${cause(TAKEN_OVER)}, closed, its work landed as #${SUCCESSOR})`) && !said(TAKEN_OVER).includes('ended without a repair'), said(TAKEN_OVER));
      // a pull request that the closing words name but that is not on main does not make «mended»
      assert.ok(!said(CLOSED).includes(`#${NAMED_BUT_OPEN}`), said(CLOSED));
      // every sent repair keeps its own task under the new line
      for (const id of [LANDED, SHOWN, CLOSED, TAKEN_OVER]) assert.ok(said(id).includes('Task: x') && l.prereqs?.[id] === undefined, `${id} lost its task or still has its wait row`);
      // an open pull request that changes a product file is a repair on its way: the repair waits
      assert.deepEqual([status(STANDS), l.prereqs?.[STANDS]?.names], ['failed', [cause(STANDS)]], 'a repair went on while its cause is still being repaired');
      // a guarded cause: a hand looks at it. «Shown right» does not send its repair again.
      assert.deepEqual([status(GUARDED), l.prereqs?.[GUARDED]?.names], ['failed', [cause(GUARDED)]], 'the repair of a guarded cause went on by «shown right»');
      assert.notEqual(l.goals[cause(GUARDED)]?.why, SHOWN_RIGHT, 'a guarded cause was ended as «shown right»');

      // what is written down
      const over = events().filter(e => e.kind === 'cause-elsewhere-over').map(e => `${String(e.cell)}:${String(e.how)}:${String(e.mended)}`).sort();
      assert.deepEqual(over, [`${LANDED}:mended:true`, `${SHOWN}:shown-right:false`, `${CLOSED}:not-repaired:false`, `${TAKEN_OVER}:mended:true`].sort(), JSON.stringify(over));
      const shown = events().filter(e => e.kind === 'cause-shown-right').map(e => `${String(e.cell)}:${String(e.pr)}:${String(e.for)}`);
      assert.deepEqual(shown, [`${cause(SHOWN)}:912:${SHOWN}`], JSON.stringify(shown));
      // GitHub was asked only about the three pull requests that are not on the open list, and by the hold door alone: no second question from here
      assert.deepEqual(Object.values(PR).map(pr => Math.min(askedOne.get(pr) ?? 0, 1)), [1, 0, 1, 0, 0, 1], `GitHub was asked about the cause pull requests ${JSON.stringify([...askedOne])}`);

      // a second round changes nothing more and says nothing twice
      l = await read();
      assert.deepEqual([l.goals[STANDS]?.status, l.goals[GUARDED]?.status], ['failed', 'failed']);
      assert.equal(events().filter(e => e.kind === 'cause-shown-right').length, 1, '«shown right» was said twice');

      ctx.recorder.event('cause-over', { mended: 2, shownRight: 1, notRepaired: 1, stillWaiting: 2 });
      return { ok: true as const };
    } finally { if (prev && source) setElanousConfigDir(prev, source); else resetElanousConfigDir(); }
  },
}];
