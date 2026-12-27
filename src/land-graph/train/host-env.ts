import { hostObservation } from '../../kit/host-liveness/observations.js';
import { recordWorldEventsWith, resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import type { WorldHostObservationEvent, WorldLedgerEvent } from '../../resource-ledger/world-ledger-events.js';
import type { Car, ShardKind } from './plan.js';

// The red signature samples three lines. Attribution needs every diagnostic, including any
// omitted by the remote printer's 30-line cap. A failed wrapper is only a summary.
export function missingDependencies(kind: ShardKind, output: string, cars: readonly Car[], manifest: () => string): string[] {
  if (kind === 'isolation' || cars.some(c => !c.files || c.files.some(f => /(^|\/)(package\.json|bun\.lockb?)$/.test(f)))) return [];
  const summaries = output.split('\n').filter(l => l.startsWith(kind === 'tsc' ? 'TSC_PREFLIGHT ' : 'RATCHET_PREFLIGHT '));
  const failed = summaries.at(-1);
  if (!failed || !/\bresult=failed\b/.test(failed)) return [];
  const count = failed.match(/\bnew_errors=(\d+)\b/)?.[1];
  // tsc emits a diagnostic count. Ratchet ends with its own measured worker footer
  // and caps the RATCHET_TEST context at 80 lines, without a compiler count.
  if (kind === 'tsc' && !count) return [];
  if (kind === 'ratchet' && (output.match(/^RATCHET_TEST /gm)?.length ?? 0) >= 80) return [];
  const names: string[] = [];
  for (const line of output.split('\n')) {
    if (/^(?:TSC_PREFLIGHT|RATCHET_PREFLIGHT|RATCHET_HOST)\b/.test(line)) continue;
    if (!/TSC_ERR|error TS\d+|result=failed|✗|\bFAIL\b|\(fail\)|timed out|\berror:/i.test(line)) continue;
    const match = /\berror TS2307: Cannot find module '([^']+)'(?: or its corresponding type declarations\.)?\s*$/.exec(line);
    if (!match || /\(fail\)|✗|\bFAIL\b|timed out|error TS\d+:.*error TS/.test(line)) return [];
    names.push(match[1]!);
  }
  if (!names.length || [...output.matchAll(/\bnew_errors=(\d+)/g)].some(m => Number(m[1]) !== names.length)) return [];
  try {
    const pkg = JSON.parse(manifest());
    // This repo declares node-pty exclusively as an optional integration.
    const groups = [pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies, pkg.elanousOptionalIntegrations];
    return names.every(name => groups.some(g => g && Object.hasOwn(g, name) && typeof g[name] === 'string')) ? [...new Set(names)] : [];
  } catch { return []; } // An unreadable tree cannot establish a host fault.
}

// Serialize the rolling hour check with the append across concurrent train workers.
export function observeMissingDependency(root: string, host: string, detail: string, now = Date.now()): void {
  const source = 'land-train:host-env';
  const row = hostObservation({ host, source, signal: 'probe', ok: false, detail, at: new Date(now).toISOString() });
  recordWorldEventsWith(resourceLedgerPath(root), events => {
    // Observation rows are validated by the resource ledger but excluded from the registry fold's union.
    const prior = events as unknown as readonly (WorldLedgerEvent | WorldHostObservationEvent)[];
    const recent = prior.some(e => e.event === 'world-host-observation' && e.source === source
      && e.host === host && Date.parse(e.at) > now - 3_600_000);
    return recent ? [] : [row] as unknown as WorldLedgerEvent[];
  });
}
