// `eln green status|width|stop`: see and steer the graph that conducts the green cells (src/kit/grid/green-command.ts). It writes one operating value and
// nothing else; what runs always goes on to its end.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { parse } from 'yaml';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import type { ChecklistHistory, ChecklistItem } from '../release-loop/checklist.js';
import { greenStatus, seedsRefuse, statusText } from '../kit/grid/green-status.js';
import { rentedReviews, rentedReviewsLine, REVIEW_LEDGER, type RentedReviews } from '../kit/grid/rented-reviews.js';
import { opsClient } from '../kit/ops-values/nexus-client.js';
import { policiesDir, resolveOpsValues, withOpsValues } from '../kit/ops-values/reader.js';

const FILE = 'green-command.yaml', KEY = `${FILE}#width`, ALLOWED = ['0', '1', '3', '8', 'all'];
interface Values { readonly width: number; readonly plan_min: number; readonly steps: Readonly<Record<string, { readonly chunks: number }>> }
const written = (): Values => parse(readFileSync(join(policiesDir(), FILE), 'utf8')) as Values;
/** The starts that no server took, by the cell their goal was asked for. The fleet's ledger is read once. */
async function fleetRefusedStarts(root: string): Promise<(cell: string) => readonly string[]> {
  const { readLedger } = await import('../kit/fleet-conductor/graph-nodes.js'), { startFault } = await import('../kit/grid/green-again.js');
  const l = readLedger({ dir: join(root, 'loop-agents/fleet-conductor') }), byGoal = new Map<string, string[]>(), found = new Map<string, string[]>();
  for (const b of Object.values(l.batches)) if (b.state === 'refused') for (const g of b.goals) byGoal.set(g, [...byGoal.get(g) ?? [], b.id]);
  for (const g of Object.values(l.goals)) if (g.askRunId && g.why && startFault(g.why)) for (const cell of g.terms?.measures?.cells ?? []) found.set(cell, [...found.get(cell) ?? [], ...byGoal.get(g.id) ?? []]);
  return cell => found.get(cell) ?? [];
}
export interface GreenCliDeps { /** is this server rented? */ readonly rented?: (host: string) => boolean; /** the promises of the board */ readonly promises?: () => readonly Pick<ChecklistItem, 'id' | 'contract'>[]; readonly refusedStarts?: (cell: string) => readonly string[]; readonly refusedByName?: (cell: string) => boolean; readonly allowed?: (cell: string) => string | undefined; readonly client?: () => Pick<ReturnType<typeof opsClient>, 'setOpsValue'>; readonly now?: () => number; /** has the stamps */ readonly stampRoot?: string; readonly history?: () => readonly ChecklistHistory[]; readonly cells?: () => readonly Pick<ChecklistItem, 'status' | 'evidence'>[] }

/** Every change of a cell on the running board and the two boards on each side of it: a cell signed in the morning may stand on the board of yesterday. */
async function boardHistory(): Promise<readonly ChecklistHistory[]> {
  const { listChecklist } = await import('../release-loop/checklist.js'), { boardVersion } = await import('../release-loop/board-version.js');
  const { assignedVersions } = await import('../release-loop/feature-store.js'), { compareVersions } = await import('../ops-dashboard/current-version.js');
  const now = boardVersion(), all = [...new Set([...assignedVersions(), now])].sort(compareVersions), at = all.indexOf(now), seen = new Set<string>();
  return all.slice(Math.max(0, at - 2), at + 3).flatMap(v => listChecklist(v).history).filter(h => { const key = JSON.stringify([h.at, h.id, h.field, h.to]); return !seen.has(key) && !!seen.add(key); });
}

/** Read the current board and adjacent assigned boards, keeping the current row on duplicates. */
async function boardCells(): Promise<readonly ChecklistItem[]> {
  const { listChecklist } = await import('../release-loop/checklist.js'), { boardVersion } = await import('../release-loop/board-version.js');
  const { assignedVersions } = await import('../release-loop/feature-store.js'), { compareVersions } = await import('../ops-dashboard/current-version.js');
  const current = boardVersion(), all = [...new Set([...assignedVersions(), current])].sort(compareVersions), at = all.indexOf(current);
  const versions = [current, ...all.slice(Math.max(0, at - 2), at + 3).filter(v => v !== current)];
  const seen = new Set<string>();
  return versions.flatMap(v => listChecklist(v).items).filter(item => !seen.has(item.id) && !!seen.add(item.id));
}

export function registerGreenCommands(program: Command, deps: GreenCliDeps = {}): void {
  const green = program.command('green').description('The graph that conducts the green cells: what it does now, how wide it may go, and stop');
  const no = (line: string, code: number): void => { console.error(line); process.exitCode = code; };
  const width = async (value: string, by: string, why: string): Promise<void> => {
    if (!ALLOWED.includes(value)) { no(`폭은 ${ALLOWED.join(', ')} 가운데 하나입니다`, 2); return; }
    try {
      const wide = value === 'all' ? Math.max(...Object.values(written().steps).map(s => s.chunks)) : Number(value), refused = wide > 1 ? seedsRefuse(elanousStateRoot()) : null;
      if (refused) { no(`폭 ${value} 은(는) 아직 안 됩니다: ${refused}`, 3); return; }
      const wrote = await (deps.client ?? opsClient)().setOpsValue({ key: KEY, value: wide, by, why });
      if (!wrote.ok) { no(`폭을 바꾸지 못했습니다: ${wrote.error}`, 3); return; }
      console.log(wide === 0 ? '멈췄습니다. 새 묶음은 1분 안에 멈추고, 돌고 있는 묶음은 끝까지 갑니다.' : `폭을 ${wide} 로 바꿨습니다. 1분 안에 적용됩니다.`);
    } catch (e) { no(`폭을 바꾸지 못했습니다: ${e instanceof Error ? e.message : String(e)}`, 1); }
  };
  green.command('status').description('Step, width, cells of each kind, running captains, new green, stamps, money, and what stops new chunks').option('--json').action(async (o: { json?: boolean }) => {
    const root = elanousStateRoot(), now = (deps.now ?? Date.now)();
    let history: () => readonly ChecklistHistory[]; try { const read = deps.history?.() ?? await boardHistory(); history = () => read; } catch (e) { history = () => { throw e; }; }
    let cells: (() => readonly Pick<ChecklistItem, 'status' | 'evidence'>[]) | undefined;
    if (deps.cells) cells = deps.cells;
    else if (!deps.history) { try { const read = await boardCells(); cells = () => read; } catch (error) { cells = () => { throw error; }; } }
    const s = greenStatus({ root, cells, stampRoot: deps.stampRoot ?? effectiveInstanceRoot(), now, history,
      values: () => { if (resolveOpsValues(root).unreadable) throw new Error('unreadable'); return withOpsValues(FILE, written(), { stateRoot: root, now, readonly: true, requiredKey: KEY }) as Values; } });
    // A server without a sign-in reviews over the relay. Nobody saw that none of them finished one: this line is the check.
    let reviews: RentedReviews | null | undefined; // undefined = no review ran on this instance yet
    if (existsSync(join(root, REVIEW_LEDGER))) try { reviews = rentedReviews(root, now, deps.rented ?? (await import('../kit/resource-facts/spot-host.js')).liveSpotHost()); } catch { reviews = null; }
    console.log(o.json ? JSON.stringify({ ...s, reviews }) : [statusText(s), ...(reviews === undefined ? [] : [rentedReviewsLine(reviews)])].join('\n'));
  });
  green.command('people').description('Cells that wait for a person, each with the cause, and new texts that wait to be read').option('--json').action(async (o: { json?: boolean }) => {
    const { readPrepareBook } = await import('../kit/grid/green-prepare.js'), { readHandsBook } = await import('../kit/grid/green-hands.js'), root = elanousStateRoot(), hands = readHandsBook(root);
    const people = Object.entries(readPrepareBook(root).people).map(([cell, x]) => ({ cell, why: x.why })), texts = hands.waiting.filter(t => hands.reading?.includes(t.cell)).map(t => ({ n: t.n, cell: t.cell, files: t.files.map(f => f.file) }));
    console.log(o.json ? JSON.stringify({ people, texts }) : [`사람을 기다리는 칸 ${people.length}`, ...people.map(x => `${x.cell}\t${x.why}`), `읽을 새 글 ${texts.length}`, ...texts.map(t => `${t.n}\t${t.cell}\t${t.files.join(' ')}`)].join('\n'));
  });
  green.command('again [cells...]').description('Take cells off the list «waits for a person» when only a refused start kept them; shows what it would do until --go').option('--why <text>', 'The cause outside the cell').option('--go', 'Do it; without it nothing is written').option('--undo <id>', 'Take one ask back').option('--by <seat>', 'who asks', process.env.ELANOUS_TRACK ?? 'OP').option('--json')
    .action(async (names: string[], o: { why?: string; go?: boolean; undo?: string; by: string; json?: boolean }) => {
      const { AGAIN_MOST, layAgain, planAgain, readAgain } = await import('../kit/grid/green-again.js'), { readPrepareBook } = await import('../kit/grid/green-prepare.js'), { randomUUID } = await import('node:crypto');
      const root = elanousStateRoot(), at = (deps.now ?? Date.now)(), id = `again-${randomUUID().slice(0, 8)}`;
      if (o.undo) {
        if (!readAgain(root).some(r => r.id === o.undo && r.kind === 'again')) { no(`${o.undo}: 그런 요청이 없습니다`, 2); return; }
        layAgain(root, { id, at, by: o.by, why: o.why ?? 'undo', kind: 'undo', of: o.undo }); console.log(o.json ? JSON.stringify({ id, undo: o.undo }) : `${o.undo} 을(를) 되돌립니다. 다음 라운드(약 1분)에 적용됩니다. 번호 ${id}`); return;
      }
      if (!names.length || names.length > AGAIN_MOST) { no(`칸은 한 번에 1~${AGAIN_MOST}개입니다`, 2); return; }
      if (!o.why?.trim()) { no('칸 밖의 원인을 --why 로 적어 주세요', 2); return; }
      const board = new Map((await (deps.promises ?? boardCells)()).map(c => [c.id, c.contract])), starts = deps.refusedStarts ?? await fleetRefusedStarts(root);
      const { directorAgain, directorRefused } = await import('../kit/requirement-judge/edge-ruling.js');
      const plan = planAgain(names, { book: readPrepareBook(root), contract: cell => board.get(cell), refusedStarts: starts, refusedByName: deps.refusedByName ?? directorRefused, allowed: deps.allowed ?? directorAgain, asked: readAgain(root), now: at });
      if (o.go && plan.go.length) layAgain(root, { id, at, by: o.by, why: o.why.trim(), kind: 'again', cells: plan.go });
      const wrote = !!o.go && plan.go.length > 0;
      console.log(o.json ? JSON.stringify({ ...(wrote ? { id } : {}), wrote, go: plan.go, stay: plan.stay }) : [
        ...plan.go.map(c => `다시\t${c.cell}\t${c.batches.join(' ')}${c.row ? `\tDIRECTOR 행 ${c.row}` : ''}`), ...Object.entries(plan.stay).map(([cell, why]) => `그대로\t${cell}\t${why}`),
        wrote ? `${plan.go.length}칸을 다시 줄에 세웁니다. 다음 라운드(약 1분)에 적용됩니다. 되돌리기: eln green again --undo ${id}` : o.go ? '쓴 것이 없습니다' : '미리보기입니다. 실행하려면 --go 를 붙이세요'].join('\n'));
    });
  green.command('text-back <cell>').description('Give a cell the text back that it had before green-hands changed it').action(async (cell: string) => {
    const { textBack } = await import('../kit/grid/green-hands-live.js'), { listChecklist } = await import('../release-loop/checklist.js'), { boardVersion } = await import('../release-loop/board-version.js'), { spawnElanousSync } = await import('../instance/spawn-elanous.js'), root = elanousStateRoot();
    const why = textBack(root, cell, listChecklist(boardVersion()).items, args => { const r = spawnElanousSync(args, { stateDir: root, encoding: 'utf8' }); return { status: r.status, out: String(r.stdout ?? ''), err: String(r.stderr ?? '') }; });
    if (why) no(`${cell}: 되돌리지 못했습니다: ${why}`, 1); else console.log(`${cell}: 앞의 글로 되돌렸습니다`);
  });
  const by = process.env.ELANOUS_TRACK ?? 'OP';
  green.command('width <n>').description('How many chunks may run at once: 0, 1, 3, 8 or all').option('--by <seat>', 'who writes', by).option('--why <text>', 'Reason', 'eln green width')
    .action((n: string, o: { by: string; why: string }) => width(n, o.by, o.why));
  green.command('stop').description('Start no new chunk; the running ones go on to their end').option('--by <seat>', 'who writes', by).option('--why <text>', 'Reason', 'eln green stop')
    .action((o: { by: string; why: string }) => width('0', o.by, o.why));
}
