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
  readonly piiFieldRe?: RegExp;
  readonly piiPatterns: readonly RegExp[];
  readonly verifyVerbs: readonly string[];
  readonly verifyRetryCount: number;
  readonly verifyRetryIntervalMs: number;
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
  if (raw.pii_field_re !== undefined && (typeof raw.pii_field_re !== 'string' || !raw.pii_field_re))
    throw new Error('computer-use.yaml screen_ledger.pii_field_re must be a non-empty string');
  if (raw.pii_patterns !== undefined && !Array.isArray(raw.pii_patterns))
    throw new Error('computer-use.yaml screen_ledger.pii_patterns must be a list of regex strings');
  return {
    retentionMs: positive(raw.retention_ms, 'retention_ms'),
    thumbnailMaxEdge: positive(raw.thumbnail_max_edge, 'thumbnail_max_edge'),
    maskName: new RegExp(raw.mask_name_re, 'i'),
    blockedApps: strings(raw.blocked_apps, 'blocked_apps'),
    typeVerbs: strings(raw.type_verbs, 'type_verbs'),
    trayStopLabel: raw.tray_stop_label,
    ...(typeof raw.pii_field_re === 'string' ? { piiFieldRe: new RegExp(raw.pii_field_re, 'i') } : {}),
    piiPatterns: raw.pii_patterns !== undefined
      ? strings(raw.pii_patterns, 'pii_patterns').map(pattern => new RegExp(pattern, 'i'))
      : [],
    verifyVerbs: strings(raw.verify_verbs, 'verify_verbs'),
    verifyRetryCount: positive(raw.verify_retry_count, 'verify_retry_count'),
    verifyRetryIntervalMs: positive(raw.verify_retry_interval_ms, 'verify_retry_interval_ms'),
  };
}

export const screenLedgerPolicy: ScreenLedgerPolicy = parseScreenLedgerPolicy(pack);

/** [x0, y0, x1, y1) in frame pixels. */
export type Rect = readonly [number, number, number, number];
export interface FrameRegion {
  /** The capture could not read the window title. */
  readonly titleUnavailable?: boolean;
  readonly motionMask?: boolean;
  /** `vault` = an Elanous vault surface; `window` = another app's window inside the frame; `field` = an input. */
  readonly kind: 'field' | 'window' | 'vault';
  readonly rect: Rect;
  readonly role?: string;
  readonly name?: string;
  readonly text?: string;
  readonly app?: string;
  readonly windowId?: string;
  readonly zIndex?: number;
}
export interface OcrTextRegion {
  readonly rect: Rect;
  readonly text: string;
}
/** One captured frame: RGBA pixels plus the accessibility regions the capture saw. */
export interface ScreenFrame {
  readonly windowId?: string;
  readonly app: string;
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
  readonly regions: readonly FrameRegion[];
  readonly ocrRegions?: readonly OcrTextRegion[];
  /** Capture interval in the same clock as secret windows, including any asynchronous acquisition. */
  readonly capturedAt?: number;
  readonly capturedUntil?: number;
  /** Trusted capture geometry: frame pixels per native input unit, and the frame's native origin.
   * Use the effective scale after resizing. Absent means commands already use native coordinates. */
  readonly inputGeometry?: { readonly scale: number; readonly origin: readonly [number, number] };
}
