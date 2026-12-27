// `eln green status|width|stop`: see and steer the graph that conducts the green cells (src/kit/grid/green-command.ts). It writes one operating value and
// nothing else; what runs always goes on to its end.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { parse } from 'yaml';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import type { ChecklistHistory, ChecklistItem } from '../release-loop/checklist.js';
import { greenStatus, seedsRefuse, statusText } from '../kit/grid/green-status.js';
import { opsClient } from '../kit/ops-values/nexus-client.js';
import { policiesDir, resolveOpsValues, withOpsValues } from '../kit/ops-values/reader.js';

const FILE = 'green-command.yaml', KEY = `${FILE}#width`, ALLOWED = ['0', '1', '3', '8', 'all'];
interface Values { readonly width: number; readonly plan_min: number; readonly steps: Readonly<Record<string, { readonly chunks: number }>> }
const written = (): Values => parse(readFileSync(join(policiesDir(), FILE), 'utf8')) as Values;
export interface GreenCliDeps { readonly client?: () => Pick<ReturnType<typeof opsClient>, 'setOpsValue'>; readonly now?: () => number; /** has the stamps */ readonly stampRoot?: string; readonly history?: () => readonly ChecklistHistory[]; readonly cells?: () => readonly Pick<ChecklistItem, 'status' | 'evidence'>[] }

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
    console.log(o.json ? JSON.stringify(s) : statusText(s));
  });
  green.command('people').description('Cells that wait for a person, each with the cause, and new texts that wait to be read').option('--json').action(async (o: { json?: boolean }) => {
    const { readPrepareBook } = await import('../kit/grid/green-prepare.js'), { readHandsBook } = await import('../kit/grid/green-hands.js'), root = elanousStateRoot(), hands = readHandsBook(root);
    const people = Object.entries(readPrepareBook(root).people).map(([cell, x]) => ({ cell, why: x.why })), texts = hands.waiting.filter(t => hands.reading?.includes(t.cell)).map(t => ({ n: t.n, cell: t.cell, files: t.files.map(f => f.file) }));
    console.log(o.json ? JSON.stringify({ people, texts }) : [`사람을 기다리는 칸 ${people.length}`, ...people.map(x => `${x.cell}\t${x.why}`), `읽을 새 글 ${texts.length}`, ...texts.map(t => `${t.n}\t${t.cell}\t${t.files.join(' ')}`)].join('\n'));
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
