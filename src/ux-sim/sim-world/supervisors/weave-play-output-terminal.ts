// WEAVE-PLAY-OUTPUT-TERMINAL (0.4.13 P1 · 내부 문서 `WEAVE-PLAY` §7) — 12-12 S: a Play's terminal output (명령·코드 노드
// stub) was dumped raw into a <pre> — ANSI colour codes as garbage, a 400-line build log scrolled from the top, an empty run
// an empty black box. The scene pins the output widget through the panel's own model: ANSI stripped · last N lines (N read
// from graphs/policies/weave-play.yaml) · [전체] opens every line · E1 empty → one «No output» line · the Workbench terminal
// cell gets the same view through the one adapter (no new widget contract).
import { readFileSync } from 'node:fs';
import { parseWeavePlayOutputPolicy, terminalView, terminalWorkbenchCell, TERMINAL_EMPTY_LINE } from '../../../../apps/pwa/src/components/editor/weave-play-model.js';
import type { PlayOutput } from '../../../nexus/api/weave-play-wire.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const ID = 'WEAVE-PLAY-OUTPUT-TERMINAL';
const POLICY_TEXT = readFileSync(new URL('../../../../graphs/policies/weave-play.yaml', import.meta.url), 'utf8');

async function run({ recorder }: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(diff) });
  const tail = parseWeavePlayOutputPolicy(POLICY_TEXT).terminalTailLines;
  recorder.event('policy', { terminalTailLines: tail });
  const out = (body: string): PlayOutput => ({ kind: 'terminal', node: 'build', title: 'bun test', body });

  // E1 — an empty run (nothing · blank lines · a lone reset code) is one «No output» line, no [전체].
  for (const body of ['', '\n\n', '\u001b[0m\n']) {
    const cell = terminalWorkbenchCell(out(body), tail);
    recorder.event('empty', { body, view: cell.view });
    if (cell.view.lines.join('|') !== TERMINAL_EMPTY_LINE || cell.view.canExpand || !cell.view.empty) return fail('E1: an empty output is not one «No output» line', cell.view);
  }

  // C1 — a long coloured log: the last N lines, no escape left, [전체] opens every line.
  const total = tail * 3;
  const log = Array.from({ length: total }, (_, i) => `\u001b[3${i % 7}m step ${i + 1}\u001b[0m`).join('\r\n');
  const short = terminalView(log, tail);
  recorder.event('tail', { total: short.total, shown: short.lines.length, hidden: short.hidden, first: short.lines[0] });
  if (short.lines.length !== tail || short.hidden !== total - tail || short.lines.at(-1) !== ` step ${total}` || !short.canExpand) return fail('C1: the tail is not the last N lines', short);
  if (short.full.includes('\u001b') || short.full.includes('\r')) return fail('C1: an escape survived', short.full.slice(0, 80));
  const full = terminalView(log, tail, true);
  recorder.event('full', { shown: full.lines.length, hidden: full.hidden });
  if (full.lines.length !== total || full.hidden !== 0) return fail('C1: [전체] did not open every line', full.lines.length);

  // C1 — the Workbench terminal cell is the same view through the one adapter.
  const cell = terminalWorkbenchCell(out(log), tail);
  recorder.event('workbench-cell', { surface: cell.surface, node: cell.node, monospace: cell.monospace, shown: cell.view.lines.length });
  if (cell.surface !== 'workbench.terminal' || !cell.monospace || JSON.stringify(cell.view) !== JSON.stringify(short)) return fail('C1: the Workbench cell drifted from the panel view', cell);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'A Play\'s terminal output: ANSI stripped · last N lines · [전체] · empty is «No output» · one Workbench adapter',
  run,
}];
