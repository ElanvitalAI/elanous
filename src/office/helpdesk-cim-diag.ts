// OFFICE-HELPDESK-CIM-DIAG — diagnose unit for the Windows office helpdesk.
// Collects canned CIM (Win32_Printer, Win32_Service, NetAdapter) plus recent
// System/Application event-log rows and returns ranked findings with evidence ids.
// PS 5.1-compatible query shapes (Get-CimInstance / Get-WinEvent -MaxEvents).
// Output feeds OFFICE-HELPDESK-SELF-HEAL-RECIPE. No host names, secrets, or codes.
//
// Mutation (proof): OFFICE_HELPDESK_CIM_DIAG=off skips ranking so the same
// synthetic scene goes RED. Default is on.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { policiesDir } from '../kit/ops-values/reader.js';

export const CIM_DIAG_CLASSES = ['Win32_Printer', 'Win32_Service', 'NetAdapter'] as const;
export type CimDiagClass = (typeof CIM_DIAG_CLASSES)[number];

/** Event window from graphs/policies/office-helpdesk-cim-diag.yaml. Clamped on read. */
export function cimDiagEventCap(): number {
  const policyPath = join(policiesDir(), 'office-helpdesk-cim-diag.yaml');
  const text = readFileSync(policyPath, 'utf8');
  const match = /^eventCap:\s*(\d+)\s*$/m.exec(text);
  const raw = match ? Number(match[1]) : 0;
  if (!Number.isFinite(raw) || raw < 1) return 1;
  if (raw > 256) return 256;
  return raw;
}

export interface CimPrinterFact {
  readonly name: string;
  readonly printerStatus: number;
  readonly workOffline: boolean;
  readonly evidenceId: string;
}

export interface CimServiceFact {
  readonly name: string;
  readonly state: string;
  readonly startMode: string;
  readonly evidenceId: string;
}

export interface CimNetAdapterFact {
  readonly name: string;
  readonly status: string;
  readonly evidenceId: string;
}

export interface CimEventFact {
  readonly logName: 'System' | 'Application';
  readonly eventId: number;
  readonly level: number;
  readonly provider: string;
  readonly message: string;
  readonly evidenceId: string;
}

/** Synthetic facts injected at the diagnose entry (live CIM is the sub-captain's job). */
export interface CimDiagFacts {
  readonly printers: readonly CimPrinterFact[];
  readonly services: readonly CimServiceFact[];
  readonly adapters: readonly CimNetAdapterFact[];
  readonly events: readonly CimEventFact[];
  /** Set when Get-WinEvent is denied. Diagnosis continues on CIM only. */
  readonly eventLogDenied?: { readonly reason: string };
}

export interface CimDiagFinding {
  readonly rank: number;
  readonly code: string;
  readonly summary: string;
  readonly evidenceIds: readonly string[];
}

export interface CimDiagResult {
  readonly ok: true;
  readonly partial: boolean;
  readonly partialReason: string | null;
  readonly eventWindow: number;
  readonly eventCap: number;
  readonly findings: readonly CimDiagFinding[];
}

export function cimDiagEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.OFFICE_HELPDESK_CIM_DIAG !== 'off';
}

function finding(
  code: string,
  summary: string,
  evidenceIds: readonly string[],
): Omit<CimDiagFinding, 'rank'> {
  return { code, summary, evidenceIds };
}

/** Rank: printer offline > stopped auto service > adapter down > error events. Stable, capped. */
export function diagnoseOfficeCim(facts: CimDiagFacts, opts?: { readonly enabled?: boolean }): CimDiagResult {
  const enabled = opts?.enabled ?? cimDiagEnabled();
  const cap = cimDiagEventCap();
  const window = facts.events.slice(0, cap);
  const partial = Boolean(facts.eventLogDenied);
  const base = {
    ok: true as const,
    partial,
    partialReason: facts.eventLogDenied?.reason ?? null,
    eventWindow: window.length,
    eventCap: cap,
  };
  if (!enabled) return { ...base, findings: [] };

  const raw: Array<Omit<CimDiagFinding, 'rank'>> = [];
  for (const p of facts.printers) {
    if (p.workOffline || p.printerStatus === 7) {
      raw.push(finding('printer-offline', `Printer ${p.name} is offline`, [p.evidenceId]));
    }
  }
  for (const s of facts.services) {
    if (s.startMode === 'Auto' && s.state !== 'Running') {
      raw.push(finding('service-stopped', `Service ${s.name} is ${s.state} (Auto)`, [s.evidenceId]));
    }
  }
  for (const a of facts.adapters) {
    if (a.status !== 'Up') {
      raw.push(finding('adapter-down', `Adapter ${a.name} is ${a.status}`, [a.evidenceId]));
    }
  }
  const errors = window.filter((e) => e.level <= 2);
  if (errors.length > 0) {
    raw.push(finding(
      'event-errors',
      `${errors.length} error event(s) in the capped window`,
      errors.map((e) => e.evidenceId),
    ));
  }
  const findings = raw.map((row, i) => ({ rank: i + 1, ...row }));
  return { ...base, findings };
}
