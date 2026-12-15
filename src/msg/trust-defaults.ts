/**
 * TRUST-RELAX (대표 11-23 «보안 기본 = 완화 · 같은 호스트 연방은 신뢰» ⊕ 대표 12-01 «불필요한 신원 확인») — the reader of
 * graphs/policies/trust-defaults.yaml: relay seats whose mail is a work order, scheduled-prompt starts that are not the 대표's
 * words, the Claude OP session shape recognised without a grant, and the never_auto list (money · security · irreversible).
 * 세 얼굴: 관측 = `seat-mail.frame {reason: federation-relay}` · `proxy.verify {via: session}` logs · 판단 근거 = this YAML ·
 * 수복과 인계 = an unreadable YAML falls back to the built-in defaults below (never to «trust nobody»).
 */
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface TrustDefaults {
  readonly federationRelays: ReadonlySet<string>;
  readonly scheduledPromptPrefixes: readonly string[];
  readonly claudeOpSession: { readonly principal: string; readonly runtimeNames: readonly string[]; readonly seatDir: string };
  readonly claudeOpSshProofMs?: number;
  readonly neverAuto: Readonly<Record<string, readonly string[]>>;
}

export const TRUST_DEFAULTS_FILE = resolve(import.meta.dir, '../../graphs/policies/trust-defaults.yaml');

const FALLBACK: TrustDefaults = {
  federationRelays: new Set(['CLAUDE-OP', 'TG-OP']),
  scheduledPromptPrefixes: ['[예약', '[scheduled'],
  claudeOpSession: { principal: 'CLAUDE-OP', runtimeNames: ['claude'], seatDir: 'OP' },
  claudeOpSshProofMs: 0,
  neverAuto: {},
};

const SEAT = /^[A-Z][A-Z0-9_-]{0,63}$/u;
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map((s) => s.trim()) : []);

/** Pure: the policy from a parsed YAML document (missing fields keep the built-in default). */
export function trustDefaultsFrom(doc: unknown): TrustDefaults {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return FALLBACK;
  const d = doc as Record<string, unknown>;
  const relays = strings(d.federation_relays).map((s) => s.toUpperCase()).filter((s) => SEAT.test(s));
  const prefixes = strings(d.scheduled_prompt_prefixes);
  const session = d.claude_op_session && typeof d.claude_op_session === 'object' ? d.claude_op_session as Record<string, unknown> : {};
  const names = strings(session.runtime_names).map((s) => s.toLowerCase());
  const neverAuto: Record<string, string[]> = {};
  if (d.never_auto && typeof d.never_auto === 'object' && !Array.isArray(d.never_auto)) {
    for (const [k, v] of Object.entries(d.never_auto as Record<string, unknown>)) neverAuto[k] = strings(v);
  }
  return {
    federationRelays: relays.length ? new Set(relays) : FALLBACK.federationRelays,
    scheduledPromptPrefixes: prefixes.length ? prefixes : FALLBACK.scheduledPromptPrefixes,
    claudeOpSession: {
      principal: typeof session.principal === 'string' && SEAT.test(session.principal.trim().toUpperCase()) ? session.principal.trim().toUpperCase() : FALLBACK.claudeOpSession.principal,
      runtimeNames: names.length ? names : FALLBACK.claudeOpSession.runtimeNames,
      seatDir: typeof session.seat_dir === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(session.seat_dir.trim()) ? session.seat_dir.trim() : FALLBACK.claudeOpSession.seatDir,
    },
    claudeOpSshProofMs: typeof d.claude_op_ssh_proof_ms === 'number' && Number.isSafeInteger(d.claude_op_ssh_proof_ms) && d.claude_op_ssh_proof_ms > 0
      ? d.claude_op_ssh_proof_ms : FALLBACK.claudeOpSshProofMs,
    neverAuto,
  };
}

let cache: { key: string; value: TrustDefaults } | null = null;

/** The live policy (re-read when the file changes). Never throws. */
export function readTrustDefaults(file: string = TRUST_DEFAULTS_FILE): TrustDefaults {
  let stamp = '-';
  try { stamp = String(statSync(file).mtimeMs); } catch { /* fallback below */ }
  const key = `${file}@${stamp}`;
  if (cache?.key === key) return cache.value;
  let value = FALLBACK;
  try { value = trustDefaultsFrom(parseYaml(readFileSync(file, 'utf8'))); } catch { value = FALLBACK; }
  cache = { key, value };
  return value;
}

/** A prompt the seat's own scheduler fired (not a person's line). Pure over the prefixes. */
export function isScheduledPrompt(text: string, prefixes: readonly string[] = readTrustDefaults().scheduledPromptPrefixes): boolean {
  const t = text.trimStart();
  return prefixes.some((p) => t.startsWith(p));
}

/** `…/elanous-hq/seats/<seatDir>` exactly (a deeper path is not the seat folder). Pure. */
/** The seats folder suffix a seat's working folder ends in (`…/elanous-hq/seats/<SEAT>`). */
export const SEAT_FOLDERS = join('/elanous-hq', 'seats');
export function isSeatFolder(cwd: string, seatDir: string): boolean {
  const clean = cwd.replace(/\/+$/u, '');
  return clean.endsWith(join(SEAT_FOLDERS, seatDir));
}
