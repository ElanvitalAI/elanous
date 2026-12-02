// RISK-PHASE-PROTOCOL — `eln risk …` (kit src/kit/risk-phase · policy graphs/policies/risk-phase.yaml · graph graphs/triggers/risk-phase.yaml).
//   tick                                    — the COS tick (LLM 0): open on the KPI-drop incident · snapshot · fan-out · dry-run · card · close
//   status                                  — the open phase (or the last one): reports table · dry-run · diagnosis
//   snapshot                                — the precise federation snapshot now (printed only · writes nothing)
//   report <phase> --from <seat> --kpi … --blocked … --decision …   — one coordinator's answer (first one per seat counts)
import type { Command } from 'commander';

export function registerRiskCommands(program: Command): void {
  const rk = program.command('risk').description('Risk-phase protocol (COS) — when the speed drops: one precise snapshot · one report request to every sub-coordinator · one observe-only dry-run · one diagnosis card to OP');
  const ctx = async () => {
    const k = await import('../kit/risk-phase/index.js');
    const l = await import('../kit/risk-phase/live.js');
    const { elanousStateRoot } = await import('../autopilot/state-paths.js');
    return { k, l, root: elanousStateRoot() };
  };
  const fail = (e: unknown): void => { console.error(`risk: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; };

  rk.command('tick').description('One COS tick (graphs/triggers/risk-phase.yaml every 10 min)').option('--json')
    .action(async (o: { json?: boolean }) => {
      try {
        const { l, root } = await ctx();
        const { mkdirSync, writeFileSync } = await import('node:fs');
        const { join } = await import('node:path');
        const now = new Date();
        const r = l.liveRiskTick(root, now);
        mkdirSync(l.riskRoot(root), { recursive: true });
        writeFileSync(join(l.riskRoot(root), 'tick.json'), `${JSON.stringify({ at: now.toISOString(), ...r })}\n`);
        if (o.json) console.log(JSON.stringify({ outcome: 'ok', ...r })); else console.log(r.lines.join('\n'));
      } catch (e) { if (o.json) console.log(JSON.stringify({ outcome: 'fail', error: e instanceof Error ? e.message : String(e) })); fail(e); }
    });

  rk.command('status').description('The open risk phase (or the last one)').option('--json')
    .action(async (o: { json?: boolean }) => {
      try {
        const { k, l, root } = await ctx();
        const policy = l.liveRiskPolicy();
        const { phases, active } = k.foldPhases(l.readRiskRows(root));
        const p = active ?? phases.at(-1) ?? null;
        if (!p) { console.log(o.json ? JSON.stringify({ phase: null }) : '위험 국면 기록 없음'); return; }
        const table = k.reportTable(policy, p, Date.now());
        if (o.json) { console.log(JSON.stringify({ phase: p.id, open: !p.closed, opened: p.open, snapshot: p.snapshot, reports: table, dryrun: p.dryrun, diagnosis: p.diagnosis, merged: p.merged, closed: p.closed })); return; }
        console.log([`${p.id} ${p.closed ? `닫힘 (${p.closed.why})` : '열림'} ← ${p.open.incident}`,
          `스냅샷 ${p.snapshot?.md ?? '없음'} · 드라이런 ${p.dryrun ? `${p.dryrun.state} — ${p.dryrun.why}` : '없음'} · 진단 ${p.diagnosis?.md ?? '없음'}`,
          ...table.map(r => `  ${r.from.padEnd(14)} ${r.state} ${r.kpi ? `· ${r.kpi}` : ''}${r.blocked ? ` · 막힘 ${r.blocked}` : ''}${r.decision ? ` · 결정 ${r.decision}` : ''}`)].join('\n'));
      } catch (e) { fail(e); }
    });

  rk.command('snapshot').description('The precise federation snapshot now — every source of risk-phase.yaml (printed only)').option('--json')
    .action(async (o: { json?: boolean }) => {
      try {
        const { k, l, root } = await ctx();
        const ports = l.liveRiskPorts(root);
        const sources: Record<string, import('../kit/risk-phase/index.js').SourceResult> = {};
        for (const s of ports.policy.sources) sources[s.id] = k.extractSource(s, ports.runSource(s));
        const snap = { schema: k.RISK_SCHEMA, at: new Date().toISOString(), phase: '(지금)', sources };
        console.log(o.json ? JSON.stringify(snap) : k.renderSnapshotMd(snap));
      } catch (e) { fail(e); }
    });

  rk.command('report <phase>').description('One sub-coordinator answer: my KPI · what blocks · the decision needed (first one per seat counts)')
    .requiredOption('--from <seat>').option('--kpi <text>', 'my KPI, one line', '').option('--blocked <text>', 'a bottleneck id of risk-phase.yaml or one line', '').option('--decision <text>', 'the decision needed (없음 = none)', '')
    .action(async (phase: string, o: { from: string; kpi: string; blocked: string; decision: string }) => {
      try { const { l, root } = await ctx(); console.log(l.recordReport(root, phase, o.from.toUpperCase(), { kpi: o.kpi, blocked: o.blocked, decision: o.decision })); }
      catch (e) { fail(e); }
    });
}
