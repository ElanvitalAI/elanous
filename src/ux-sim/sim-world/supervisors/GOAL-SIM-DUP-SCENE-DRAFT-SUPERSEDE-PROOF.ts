// GOAL-SIM-DUP-SCENE-DRAFT-SUPERSEDE-PROOF — SIM-DUP-SCENE-DRAFT-SUPERSEDE (0.4.20).
// S: 12-18 17:3x 79/142 draft rules-and-ratchets REDs were «changed sim registrations have a single owner» — 78 of them a PR's new
//    scene YAML on an id main already owns in another pack. The ratchet said «keep one registration»; nobody said which, or why.
// Q: from the same pack tree the ratchet reads, does each collision get one machine verdict the repair lane can act on —
//    the same cell → supersede (close list) · another cell → rename (suggested id) · the same module → drop the PR's row —
//    with the PR side found by «touched», whatever the world order, and main-only collisions left alone?
// REAL path: simPackCollisions (pack-loader · the kernel's loadSimWorldPack registrations) · resolveDupScenes · formatDupResolution
//   (the exact line the ratchet prints). Fakes: a pack tree in the universe (main's registration ⊕ the PR's copy · expect shards
//   tagged «<date> <CELL>») · seeds 1..2 put the PR's world before / after main's in discovery order.
// Literal expectations · no ssh · no LLM · no shadow mode.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { formatDupResolution, resolveDupScenes } from '../pack-dup-resolve.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const seed of [1, 2]) {
    const root = join(ctx.universeRoot, `seed-${seed}`, 'src/ux-sim/worlds');
    const write = (file: string, data: unknown) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(data)); return file; };
    const shard = (world: string, id: string, cell: string) => write(join(root, 'expect', world, `${id}.json`),
      { schema: 1, entries: { [`${world}/${id}`]: { expect: 'green', greenSince: `2026-12-18 ${cell}`, reason: 'fixture' } } });
    // main owns ID in world «land» · the PR's world sorts after (seed 1: «supervisors») or before (seed 2: «aaa») main's
    const prWorld = seed === 1 ? 'supervisors' : 'aaa';
    const ID = 'GOAL-CELL-A-PROOF';
    const mainModule = 'src/ux-sim/sim-world/land/cell-a.ts';
    write(join(root, 'packs/land/cell-a.yaml'), { schema: 1, world: 'land', scenarios: [{ id: ID, module: mainModule }] });
    shard('land', ID, 'CELL-A');
    const prPack = (module: string) => write(join(root, `packs/${prWorld}/pr.yaml`), { schema: 1, world: prWorld, scenarios: [{ id: ID, module }] });
    const prShard = (cell: string) => shard(prWorld, ID, cell);

    // ① main alone (including an untouched main-only collision), nothing changed → no verdict (0 baseline deductions)
    write(join(root, 'packs/land/main-dup-1.yaml'), { schema: 1, world: 'land', scenarios: [{ id: 'GOAL-MAIN-ONLY-DUP', module: 'src/ux-sim/sim-world/land/m1.ts' }] });
    write(join(root, 'packs/other-main/main-dup-2.yaml'), { schema: 1, world: 'other-main', scenarios: [{ id: 'GOAL-MAIN-ONLY-DUP', module: 'src/ux-sim/sim-world/other-main/m2.ts' }] });
    if (resolveDupScenes(root, new Set()).length) return fail(`seed ${seed}: an unchanged tree has no verdict`, resolveDupScenes(root, new Set()));

    // ② the 12-18 shape: the PR redoes CELL-A with its own module in another pack → supersede (close list)
    let pack = prPack(`src/ux-sim/sim-world/${prWorld}/cell-a-again.ts`); let pshard = prShard('CELL-A');
    const rs = resolveDupScenes(root, new Set([pack, pshard]));
    if (rs.length !== 1 || rs[0]!.verdict !== 'supersede' || rs[0]!.pr.source !== pack || rs[0]!.main.world !== 'land')
      return fail(`seed ${seed}: the same cell on both sides is a supersede, PR side = the touched one`, rs);
    const line = formatDupResolution(rs[0]!);
    if (!line.startsWith(`Duplicate sim scene ${ID} in `) || !line.includes('→ supersede: cell CELL-A') || !line.includes('close list'))
      return fail(`seed ${seed}: the ratchet line keeps the old head and names the action`, line);

    // ③ another cell took the id → rename, suggested from the PR's own cell
    pshard = prShard('CELL-B');
    const rs3 = resolveDupScenes(root, new Set([pack, pshard]));
    if (rs3.length !== 1 || rs3[0]!.verdict !== 'rename' || rs3[0]!.suggestedId !== 'GOAL-CELL-B-PROOF' || rs3[0]!.main.cell !== 'CELL-A' || rs3[0]!.pr.cell !== 'CELL-B')
      return fail(`seed ${seed}: another cell is a rename to its own GOAL id`, rs3);
    if (!formatDupResolution(rs3[0]!).includes('rename the PR\'s id to GOAL-CELL-B-PROOF')) return fail(`seed ${seed}: rename line`, formatDupResolution(rs3[0]!));

    // ④ the PR re-registered main's very module → drop the PR's row (whatever its shard says)
    pack = prPack(mainModule);
    const rs4 = resolveDupScenes(root, new Set([pack]));
    if (rs4.length !== 1 || rs4[0]!.verdict !== 'drop-registration' || !formatDupResolution(rs4[0]!).includes(`delete the row in ${pack}`))
      return fail(`seed ${seed}: the same module is a drop-registration`, rs4);

    // ⑤ an untagged PR scene (no shard) on a taken id → rename without a guessed id
    rmSync(join(root, 'expect', prWorld), { recursive: true, force: true });
    pack = prPack(`src/ux-sim/sim-world/${prWorld}/other.ts`);
    const rs5 = resolveDupScenes(root, new Set([pack]));
    if (rs5.length !== 1 || rs5[0]!.verdict !== 'rename' || rs5[0]!.suggestedId !== undefined || rs5[0]!.pr.cell !== null)
      return fail(`seed ${seed}: an untagged PR scene is renamed with no guessed id`, rs5);
    ctx.recorder.event(`sim-dup-resolve-seed-${seed}`, { prWorld, verdicts: ['supersede', 'rename', 'drop-registration', 'rename'] });
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SIM-DUP-SCENE-DRAFT-SUPERSEDE-PROOF',
    title: '중복 장면 등록 기계 판정 — 같은 칸이면 supersede(닫기 목록) · 다른 칸이면 rename(GOAL-<칸>-PROOF) · 같은 모듈이면 PR 행 삭제 · PR 쪽 = 건드린 쪽',
    run: scene,
  },
];
