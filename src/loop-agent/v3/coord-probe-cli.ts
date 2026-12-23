// `eln loop probe` — COORD-PROBE-30M (대표 12-05 08:43): one federation homeostasis cycle now (내부 문서 `FEDERATION-HOMEOSTASIS`).
// The same door the fed-auditor elan's body kind runs every 30 min (graphs/loop-agents/fed-auditor · wake cron). Light CLI lane
// (src/cli/light-entry-route.ts → src/light-cli.ts): no full command registry. Diagnosis only — it writes rows and cards, never acts.
import type { Command } from 'commander';

export function registerProbeCommand(loop: Command): void {
  loop.command('probe').description('Federation homeostasis now: grade every coordinator (7 vital signs) and host (infra hygiene) · prescriptions → GUARDIAN desired-state rows · verify last cycle · one COS digest — page <state>/loop-agents/fed-auditor/homeostasis/latest.md')
    .option('--json', 'Print the cycle as JSON')
    .option('--fresh', 'Measure now (over a minute on a busy HQ). Without it: the last measurement and when it was taken; the fed-auditor measures every 30 minutes')
    .option('--state-root <dir>', 'State root (default the instance state root)')
    .action(async (o: { json?: boolean; fresh?: boolean; stateRoot?: string }) => {
      try {
        const { runHomeostasisCycle, lastCycle } = await import('../../kit/coord-homeostasis/live.js');
        const stateRoot = o.stateRoot ?? (require('../../instance/resolve.js') as typeof import('../../instance/resolve.js')).effectiveInstanceRoot();
        if (!o.fresh) {
          const last = lastCycle(stateRoot);
          console.log(o.json ? JSON.stringify(last) : last.at ? `${last.page}\n잰 시각 ${last.at} (${last.ageMin}분 전) · 새로 재기 = eln loop probe --fresh` : '아직 잰 값이 없다 · 새로 재기 = eln loop probe --fresh');
          return;
        }
        const r = await runHomeostasisCycle({ stateRoot });
        if (o.json) {
          console.log(JSON.stringify({ at: r.diagnosis.at, line: r.line, page: r.page, federation: r.diagnosis.federation, new: r.diagnosis.newFindings.map(f => f.key),
            cleared: r.diagnosis.cleared, prescriptions: r.diagnosis.prescriptions, ...r.view, mail: r.mail, drills: r.drills, read: r.read, ms: r.ms }));
          return;
        }
        console.log(r.page);
        console.log(`${r.line} · 새 징후 ${r.diagnosis.newFindings.length} · Prescription rows ${r.view.prescriptionRows.length} · 카드 ${r.mail.cards} · ${r.ms}ms · 읽음 ${r.read.bytes}B`);
      } catch (e) { console.error(`loop probe: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
}
