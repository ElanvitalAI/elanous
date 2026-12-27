import { authorRows } from './judge-caps.js';
import { sceneAuthorId } from './scene-author-id.js';
// JUDGE-SCENE-AUTHOR-SUPPLY · observe the butler's bound scale queue, recheck the current
// contract and registry, then hand one implementation to the board. Its id survives retries.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt } from '../../git-fs/smart-run.js';
import type { TickReport } from '../../judge-butler/body.js';
import { butlerHome } from '../../judge-butler/memory.js';
import { butlerTarget } from '../../judge-butler/live.js';
import { addItem, listChecklist, type ChecklistAddInput } from '../../release-loop/checklist.js';
import { defaultGreenTriageGitLog, evidencePrRefs, HQ_REPO_DIR, parseMergeLog } from '../../release-loop/green-triage.js';
import { SIM_WORLD_IDS } from '../../ux-sim/sim-world/types.js';
import { parseGoalContract, type GoalContract } from '../goal-contract/index.js';
import { contractUnregisteredScenes, type SceneWorlds } from '../requirement-judge/contract-evidence.js';
import { simWorldScenes } from '../requirement-judge/sim-evidence-scenes.js';
import { loadPullPolicy } from '../work-pull/index.js';
import type { SelfLever } from './self-breach-act.js';
import { draftRows } from '../goal-contract/copied-rows.js';

type Cell = { id: string; status: string; evidence?: string; contract?: GoalContract };
type Board = { version: string; cells: readonly Cell[]; add(item: ChecklistAddInput): void };
interface Doors {
  board(): Board;
  diff(pr: number): string | null;
  worlds?: SceneWorlds;
}

function liveDoors(): Doors {
  let history: { repo: string; merged: Map<number, string> } | undefined;
  return {
    board() {
      const target = butlerTarget({ hqRoot: dirname(HQ_REPO_DIR) });
      if (!target.actable) throw new Error(target.why);
      const version = target.version;
      return { version, cells: listChecklist(version).items, add: item => addItem(version, item) };
    },
    diff(pr) {
      if (!history) {
        const { repo, log } = defaultGreenTriageGitLog();
        history = { repo, merged: parseMergeLog(log) };
      }
      const sha = history.merged.get(pr);
      if (!sha) return null;
      // First-parent diff still works after the branch is deleted or merged into main.
      const diff = gitAt(history.repo)(['diff', '--no-ext-diff', '--numstat', sha + '^1', sha]);
      return diff.status === 0 && diff.stdout.trim() ? `#${pr} @${sha} (+/- files)\n${diff.stdout.trim()}` : null;
    },
  };
}

export function workItem(cell: string, source: GoalContract, id: string, ref: string, delta: string, existing = false): ChecklistAddInput {
  const [world, scene] = ref.split('/');
  const device = SIM_WORLD_IDS.find(w => w === world)!;
  const proof = { kind: 'sim', status: 'new', ref } as const;
  const path = `src/ux-sim/sim-world/${ref}.ts`;
  const claim = `Prove ${cell} with synthetic events at the real entry point in ${path}`;
  const doneCriterion = [claim, existing ? `Extend the existing scene ${ref} to measure every named row. Run both engines and show the disabling mutation fails.` : `Register ${ref} in the world pack. Run both engines and show the disabling mutation fails.`,
    'Open a small scene PR with this exact line so the judge binds the new head to both cells:',
    `칸: ${cell} · ${id}`, 'Review the landed change with git show at the commit below.', delta,
    ...source.core.map(c => `${c.id} [${c.proof.ref}, security4=${c.security4}] ${c.claim}`),
    ...source.edges.map(e => `${e.id} [${e.proof.ref}] ${e.case} (${e.expect})`),
    ...(source.universe ?? []).map(u => `${u.id} [${u.universe}] ${u.event}`),
    // Quoted evidence commands from the source must not mark this new item as already measured.
  ].join('\n').replaceAll('eln sim run ', 'Run scene ');
  return {
    id, title: `Author ${ref} for ${cell}`, dispatchKind: 'code', priority: 'P0',
    owner: loadPullPolicy().ownership?.supervisorSeats[0],
    source: `judge-scene-author ${cell} ${ref}`, origin: { by: 'generator', generator: 'judge-butler', purpose: 'work' },
    doneCriterion, contract: {
      contract: 'goal-contract@1', goal: id, sim: { device, status: 'exists' },
      core: [{ id: 'C1', claim, security4: 'none', proof }],
      edges: [{ id: 'E1', case: draftRows(`${ref} for ${cell}`).edge, expect: 'pinned', proof }],
      universe: [{ id: 'U1', universe: 'test', event: `Inject the events for ${scene} at the real entry point`, proof }],
    },
  };
}

/** JUDGE-SCENE-AUTHOR-BATCH (12-21 live: 137 cells refused «계약 장면 미등록» · one item per pull at a 4/h floor = 12 items in 12h):
 *  one pull registers every distinct missing scene the bound queue names, up to `max` (the door's own per-hour ceiling — a guard,
 *  not a rate). The self-breach cap still counts pulls, never the items inside one (judge-caps). */
export function sceneAuthorBatchMax(path = join(import.meta.dir, '../../../graphs/policies/coordinator-authority.yaml')): number {
  try {
    const { parse } = require('yaml') as typeof import('yaml');
    const doc = parse(readFileSync(path, 'utf8')) as { organs?: Record<string, { decisions?: Record<string, { per_hour_ceiling?: unknown }> }> };
    const n = doc.organs?.tc?.decisions?.['judge-scene-author']?.per_hour_ceiling;
    return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : 1;
  } catch { return 1; }
}

export function judgeSceneAuthorLever(root: string, doors = liveDoors(), max = sceneAuthorBatchMax()): SelfLever {
  const read = () => {
    const tick = JSON.parse(readFileSync(join(butlerHome(root), 'last-tick.json'), 'utf8')) as TickReport;
    return authorRows(tick);
  };
  let selected: { board: Board; items: ChecklistAddInput[] } | undefined;
  let why = '';
  return {
    inputKey: () => createHash('sha256').update(JSON.stringify(read())).digest('hex'),
    snapshot() {
      selected = undefined;
      why = 'No bound refusal requires scene authoring';
      const rows = read();
      if (!rows.length) return null;
      const board = doors.board();
      const cells = new Map(board.cells.map(c => [c.id, c]));
      const items: ChecklistAddInput[] = [];
      const picked: { id: string; cell: string; ref: string; pr: number }[] = [];
      const taken = new Set<string>();
      for (const row of rows) {
        if (items.length >= max) break;
        const c = cells.get(row.cell);
        if (row.cell.startsWith('SCENE-AUTHOR-') || c?.status !== 'yellow' || !evidencePrRefs(c.evidence ?? '').includes(row.pr!)) continue;
        const parsed = parseGoalContract(c.contract);
        if ('error' in parsed) { why = `${c.id} needs contract intake first`; continue; }
        const worlds = doors.worlds ?? simWorldScenes;
        for (const ref of contractUnregisteredScenes(parsed.value, worlds, c.id)) {
          if (items.length >= max) break;
          const [world, scene] = ref.split('/');
          if (!world || !worlds(world) || !SIM_WORLD_IDS.some(w => w === world) || !/^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*$/u.test(scene ?? '') ||
              scene === 'BUILD-SIM-DEVICE' || ref !== `${world}/${scene}`) continue;
          const id = sceneAuthorId(c.id, ref);
          if (cells.has(id) || taken.has(id)) { why = `${id} already registered`; continue; }
          const diff = doors.diff(row.pr!);
          if (!diff) { why = `Landed diff unreadable for #${row.pr}`; continue; }
          taken.add(id);
          items.push(workItem(c.id, parsed.value, id, ref, diff));
          picked.push({ id, cell: c.id, ref, pr: row.pr! });
        }
      }
      if (!items.length) return null;
      selected = { board, items };
      return { version: board.version, items: picked };
    },
    pull() {
      if (!selected) return { ok: false, why };
      const { board, items } = selected;
      selected = undefined;
      const added: string[] = [];
      let failed = '';
      for (const item of items) {
        try { board.add(item); added.push(item.id); } catch (e) { failed ||= `${item.id}: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`; }
      }
      if (!added.length) return { ok: false, why: `No scene item registered — ${failed}` };
      return { ok: true, why: `Registered ${board.version} ${added.length} scene item(s) ${added.join(' · ')}${failed ? ` · failed ${failed}` : ''}` };
    },
  };
}
