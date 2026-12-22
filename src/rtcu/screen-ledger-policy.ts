// Screen ledger settings read from graphs/policies/computer-use.yaml. The CLI and the public web build read
// them without the desktop app source, so they live here; the desktop ledger re-exports them.
import pack from '../../graphs/policies/computer-use.yaml';

export interface ScreenLedgerPolicy {
  readonly retentionMs: number;
  readonly thumbnailMaxEdge: number;
  readonly maskName: RegExp;
  readonly blockedApps: readonly string[];
  readonly typeVerbs: readonly string[];
  readonly trayStopLabel: string;
}

function strings(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string' && item.trim()))
    throw new Error(`computer-use.yaml screen_ledger.${field} must be a list of names`);
  return value;
}
function positive(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0)
    throw new Error(`computer-use.yaml screen_ledger.${field} must be a positive integer`);
  return value;
}

export function parseScreenLedgerPolicy(doc: unknown): ScreenLedgerPolicy {
  const section = doc && typeof doc === 'object' ? (doc as Record<string, unknown>).screen_ledger : undefined;
  if (!section || typeof section !== 'object') throw new Error('computer-use.yaml screen_ledger missing');
  const raw = section as Record<string, unknown>;
  if (typeof raw.mask_name_re !== 'string' || !raw.mask_name_re) throw new Error('screen_ledger.mask_name_re missing');
  if (typeof raw.tray_stop_label !== 'string' || !raw.tray_stop_label.trim()) throw new Error('screen_ledger.tray_stop_label missing');
  return {
    retentionMs: positive(raw.retention_ms, 'retention_ms'),
    thumbnailMaxEdge: positive(raw.thumbnail_max_edge, 'thumbnail_max_edge'),
    maskName: new RegExp(raw.mask_name_re, 'i'),
    blockedApps: strings(raw.blocked_apps, 'blocked_apps'),
    typeVerbs: strings(raw.type_verbs, 'type_verbs'),
    trayStopLabel: raw.tray_stop_label,
  };
}

export const screenLedgerPolicy: ScreenLedgerPolicy = parseScreenLedgerPolicy(pack);
