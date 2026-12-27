import type { Command } from 'commander';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { readDetectionKpi } from './detection-kpi.js';
import {
  answerHitlBundle,
  resolveImmuneHitl,
  type AnswerHitlBundleInput,
  type ResolveImmuneHitlInput,
} from './hitl-bundle.js';
import { withdrawMemory } from './memory-ledger.js';

async function readJsonStdin(): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; reason: string }> {
  const raw = (await Bun.stdin.text()).trim();
  if (!raw) return { ok: false, reason: 'Empty JSON input on stdin' };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, reason: 'JSON input must be an object' };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `Invalid JSON input: ${msg.replace(/[\r\n]+/g, ' ').trim()}` };
  }
}

export function registerImmuneCommands(program: Command): void {
  const immune = program.command('immune').description('Immune system observations and HITL bundle handling');
  immune
    .command('withdraw <key> <reason>').description('Append an invalidation for an immune memory key')
    .action((key: string, reason: string) => {
      try { withdrawMemory(key, reason); console.log(`Withdrawn: ${key}`); }
      catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
    });
  immune
    .command('kpi').description('Detection latency from retained chaos drill evidence (detection time minus injection time)')
    .option('--json', 'JSON evidence and latency statistics, separated by universe')
    .action((opts: { json?: boolean }) => {
      const report = readDetectionKpi(elanousStateRoot());
      if (opts.json) { console.log(JSON.stringify(report, null, 2)); return; }
      console.log('Immune detection latency (ms; retained drill ledger; nearest-rank percentiles)');
      for (const r of report.universes) console.log(`${r.universe}: ${r.detected}/${r.injections} detected, ${r.undetected} undetected, ${r.invalid} invalid; p50=${r.p50Ms ?? 'unmeasured'} p95=${r.p95Ms ?? 'unmeasured'} max=${r.maxMs ?? 'unmeasured'}`);
      console.log(`Orphan detections: ${report.orphanDetections}`);
    });

  immune
    .command('hitl').description('Resolve an unresolved immune case into hitl-bundle@1 or autonomous closure (JSON on stdin)')
    .action(async () => {
      const parsed = await readJsonStdin();
      if (!parsed.ok) {
        console.log(JSON.stringify({ ok: false, status: 'refused', reason: parsed.reason, excludedTargets: [], cosDelivered: 0, opContacted: 0 }));
        process.exitCode = 1;
        return;
      }
      const result = resolveImmuneHitl({
        ...(parsed.data as unknown as Omit<ResolveImmuneHitlInput, 'stateRoot'>),
        stateRoot: elanousStateRoot(),
      });
      console.log(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    });

  immune
    .command('hitl-answer').description('Record a human answer to a hitl-bundle@1 into immune memory (JSON on stdin)')
    .action(async () => {
      const parsed = await readJsonStdin();
      if (!parsed.ok) {
        console.log(JSON.stringify({ ok: false, reason: parsed.reason }));
        process.exitCode = 1;
        return;
      }
      const result = answerHitlBundle({
        ...(parsed.data as unknown as Omit<AnswerHitlBundleInput, 'stateRoot'>),
        stateRoot: elanousStateRoot(),
      });
      console.log(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    });
}
