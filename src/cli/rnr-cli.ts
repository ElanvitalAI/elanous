// `eln rnr show [영역|자리]` — RNR-MAP-ONE-SOURCE (대표 11-30 21:2x «책임은 누가 지는가»). The R&R map (graphs/policies/liaison-map.yaml
// `rnr:`) as one sheet for the OP retro and the CEO report: per seat «A 인 영역 · KPI · R · D 권한 · C · I · 받는 사건» · per domain A·R·D·C·I ·
// no target = every domain on one line. Read only — change the YAML (eln federation lint checks it).
import type { Command } from 'commander';

import type { LiaisonMap } from '../kit/liaison/index.js';

export interface RnrCliIo { readonly log: (s: string) => void; readonly error: (s: string) => void; readonly setExit?: (c: number) => void;
  /** The map to read (sim/test seam) — default the live graphs/policies/liaison-map.yaml. */
  readonly load?: () => LiaisonMap | null;
  /** Optional RNR-A-EXECUTION-KPI provider (sim/test seam or live reader). */
  readonly loadExecutionKpi?: () => import('../kit/liaison/index.js').AExecutionKpiSummary | null }
export function registerRnrCommands(program: Command, out: RnrCliIo = { log: s => console.log(s), error: s => console.error(s) }): void {
  const setExit = out.setExit ?? ((c: number) => { process.exitCode = c; });
  const rnr = program.command('rnr').description('R&R map (책임 지도) — A·R·D·C·I per domain, from graphs/policies/liaison-map.yaml rnr');
  rnr.command('show').argument('[target]', 'a domain (공급 · 착지 · LLM 배분 …) or an actor/group address (OP · GUARDIAN · HANDS …)')
    .description('One sheet: a seat\'s A domains · declared action_rights (commands·ledgers·policies / non-executing reason / deficit) · KPI · D powers · events — or a domain\'s A·R·D·C·I — or every domain')
    .option('--json', 'the domains as JSON')
    .action(async (target: string | undefined, opts: { json?: boolean }) => {
      const k = await import('../kit/liaison/index.js');
      const map = out.load ? out.load() : k.loadLiaisonMap();
      if (!map) { out.error(`rnr: ${k.LIAISON_MAP_PATH} unreadable or invalid — eln federation lint`); setExit(2); return; }
      if (opts.json) { out.log(JSON.stringify([...map.rnr.domains.values()].filter(d => !target || d.id === target || [...d.A, ...d.R, ...d.C, ...d.I, ...d.D.flatMap(r => r.by)].includes(target.toUpperCase())), null, 2)); return; }
      const lines = k.rnrCard(map, target ?? null);
      if (!lines) { out.error(`rnr: «${target}» is neither a domain (${[...map.rnr.domains.keys()].join(' · ')}) nor an actor/group`); setExit(2); return; }
      for (const l of lines) out.log(l);
    });
  rnr.command('execution-kpi')
    .description('RNR-A-EXECUTION-KPI: show 1-hour accountable-actor directive execution rate & non-execution reasons (situation or --retro / --json)')
    .option('--retro', 'format as hourly retro markdown section')
    .option('--json', 'output structured JSON')
    .action(async (opts: { retro?: boolean; json?: boolean }) => {
      const k = await import('../kit/liaison/index.js');
      const kpi = out.loadExecutionKpi ? out.loadExecutionKpi() : null;
      if (!kpi) {
        out.log('책임자 이행률 관측불명(사건 원천 미연결)');
        return;
      }
      if (opts.json) { out.log(JSON.stringify(kpi, null, 2)); return; }
      out.log(opts.retro ? k.formatAExecutionRetroSection(kpi) : k.aExecutionSituationLine(kpi));
    });
}
