// BOARD-LIVE-PROOF-WAIT-SHOWN — a signed cell that still owes a real run is listed apart and left out of the completed count.
// Real parts: the CLI's renderer, the Telegram/TUI board and the shipped judging.yaml rule. 🔗 내부 문서 `OPERATIONS` §1
import { deepStrictEqual, ok } from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderChecklist } from '../../../cli/release-checklist-read-cli.js';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { renderChecklistBoard } from '../../../release-loop/checklist-board.js';
import { summarizeProven } from '../../../release-loop/checklist-proof-wait.js';
import type { Checklist, ChecklistItem } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

const cell = (id: string, over: Partial<ChecklistItem>): ChecklistItem => ({ id, title: id, status: 'green', ...over }) as ChecklistItem;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOARD-LIVE-PROOF-WAIT-SHOWN',
  title: 'A signed cell without its real-device run is shown as waiting, and counts as complete once the run is attached',
  async run({ seed }) {
    const run = `board-proof-${seed}`, runs = join(effectiveInstanceRoot(), 'graph-runs');
    const contract = { live_proof: [{ kind: 'windows', what: 'one run on a Windows PC' }] } as ChecklistItem['contract'];
    const board = (evidence: string): Checklist => ({ version: '9.9.9', released: '', dev: '9.9.9-dev.0', history: [], items: [
      cell('PLAIN', { doneCriterion: 'the scene is green' }),
      cell('OLD-DEVICE', { doneCriterion: '장면 GREEN + 실기 1회' }),
      cell('DECLARED', { doneCriterion: 'the scene is green', contract, evidence }),
      cell('SHIPPED-DEVICE', { status: 'done', doneCriterion: '실기 1회' }),
      cell('OPEN-DEVICE', { status: 'yellow', doneCriterion: '실기 1회' }),
    ] }) as unknown as Checklist;
    const view = async (data: Checklist, summarize = summarizeProven) => {
      const text: Record<string, string> = {}; let json = '';
      for (const mode of ['status', 'list'] as const) {
        const lines: string[] = [];
        await renderChecklist(data, {}, mode, false, undefined, false, line => { lines.push(line); }, async () => {}, summarize);
        text[mode] = lines.join('\n');
      }
      await renderChecklist(data, {}, 'status', true, undefined, false, () => {}, async line => { json = line; }, summarize);
      const out = JSON.parse(json) as { green: number; done: number; yellow: number; proofWait: { id: string }[] | null; items: { id: string; status: string }[] };
      return { status: text.status!, list: text.list!, out };
    };
    rmSync(join(runs, `${run}.json`), { force: true }); // the same seed runs twice in one state folder
    const claimed = `실제 증명 windows — run:${run} · 칸 DECLARED · rc 0`;
    const before = await view(board(claimed)); // the line names a run that is not there
    deepStrictEqual([before.out.green, before.out.done, before.out.yellow, before.out.proofWait!.map(w => w.id)], [1, 0, 1, ['OLD-DEVICE', 'DECLARED', 'SHIPPED-DEVICE']]);
    ok(before.status.includes('🟢 1 · 🟡 1 · 🔴 0 · ✅ 0'));
    for (const text of [before.status, before.list]) ok(text.includes('실제 증명 대기 3(완료 수에서 뺌): OLD-DEVICE, DECLARED, SHIPPED-DEVICE'));
    ok(/🟢 DECLARED .*실제 증명 대기/u.test(before.list) && !/🟢 PLAIN .*실제 증명 대기/u.test(before.list) && !/OPEN-DEVICE .*실제 증명 대기/u.test(before.list));
    // The rule cannot be read: nothing is taken off the count, and both views say so.
    const unread = await view(board(claimed), data => summarizeProven(data, () => { throw new Error('unreadable'); }));
    deepStrictEqual([unread.out.green, unread.out.done, unread.out.proofWait], [3, 1, null]);
    for (const text of [unread.status, unread.list]) ok(text.includes('실제 증명 대기: 확인 못 함'));
    ok(renderChecklistBoard(board(claimed)).includes('초록 1 · 노랑 1 · 빨강 0 · 끝 0 · 실제 증명 대기 3'));
    // The signature itself is untouched.
    deepStrictEqual(before.out.items.map(i => i.status), ['green', 'green', 'green', 'done', 'yellow']);
    mkdirSync(runs, { recursive: true });
    writeFileSync(join(runs, `${run}.json`), '{"status":"done"}\n');
    const after = await view(board(claimed));
    deepStrictEqual([after.out.green, after.out.proofWait!.map(w => w.id)], [2, ['OLD-DEVICE', 'SHIPPED-DEVICE']]);
    return { ok: true };
  },
}];
