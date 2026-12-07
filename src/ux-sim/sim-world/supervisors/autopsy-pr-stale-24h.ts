import {
  createBody,
  type AutopsyDeps,
  type AutopsyRow,
  type CellRow,
  type Death,
} from '../../../loop-agent/bodies/autopsy.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { graphBodyTick, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AUTOPSY-PR-STALE-24H',
  title: 'Three stale PR closures open one structural repair cell with all three references',
  async run(ctx) {
    const { card } = readGraphBody('autopsy-agent');
    const stateRoot = ctx.universeRoot;
    const start = Date.parse('2026-12-06T12:00:00Z');
    const tickMs = (card.rights.cooldownMin + 1) * 60_000;
    const refs = ['pr:101', 'pr:102', 'pr:103'];
    const deaths: Death[] = [];
    const rows: AutopsyRow[] = [];
    const cells: CellRow[] = [];
    const opened: Array<{ id: string; title: string; body: string; source: string }> = [];
    const deps: AutopsyDeps = {
      deaths: () => ({ deaths, unknown: [] }),
      rows: () => rows,
      record: batch => { rows.push(...batch); },
      cells: () => cells,
      openCell(id, title, body, source) {
        opened.push({ id, title, body, source });
        return { ok: true, line: `Opened ${id}` };
      },
      recordCell: cell => { cells.push(cell); },
    };
    const ports: AgentPorts = {
      memory: fileAgentMemory(stateRoot, card.id, card.supervisor),
      post: () => null,
      beat: () => undefined,
      speak: () => undefined,
      llm: null,
    };
    const body = createBody({ stateRoot, card }, deps);
    const tick = async (step: number) => {
      const { report } = await graphBodyTick('autopsy-agent', {
        stateRoot, body, ports, now: new Date(start + step * tickMs),
      });
      ctx.recorder.event('autopsy-tick', {
        step, acted: report.acted, failed: report.failed, error: report.error ?? null,
        classified: rows.length, opened: opened.length,
      });
      return !report.error && report.failed.length === 0;
    };
    const fail = (diff: string) => ({ ok: false as const, diff });

    for (const [index, ref] of refs.entries()) {
      const death: Death = {
        id: ref, ref, kind: 'pr-closed', cls: null,
        text: 'Closed after remaining stale for 24h.',
        at: new Date(start + index * tickMs).toISOString(),
      };
      deaths.push(death);
      ctx.recorder.event('pr-closed', { ...death });
      if (!await tick(index)) return fail(`Autopsy tick failed after ${ref}`);
      if (opened.length !== 0) return fail(`A repair cell was opened during classification of ${ref}`);
    }
    if (rows.length !== refs.length || rows.some((row, index) =>
      row.ref !== refs[index] || row.cls !== 'pr:stale-24h' || row.basis !== 'text'
    )) return fail(`Expected three stale PR classifications, got ${JSON.stringify(rows)}`);

    if (!await tick(3)) return fail('The repair tick failed');
    const cellId = 'AUTOPSY-PR-STALE-24H';
    const [cell] = opened;
    ctx.recorder.event('repair-cell', { opened, recorded: cells });
    if (opened.length !== 1 || cell?.id !== cellId ||
      cell.title !== '[부검] pr:stale-24h 반복 3회 — 구조 수리' ||
      !refs.every(ref => cell.body.includes(ref)) ||
      cell.source !== `loop:autopsy ${refs.join(' ')}` ||
      cells.length !== 1 || cells[0]?.cellId !== cellId || cells[0].cls !== 'pr:stale-24h'
    ) return fail(`Expected one repair cell with all three references, got ${JSON.stringify({ opened, cells })}`);

    if (!await tick(4) || opened.length !== 1 || cells.length !== 1) {
      return fail('A repeated tick failed to preserve the single repair cell');
    }
    return { ok: true };
  },
}];
