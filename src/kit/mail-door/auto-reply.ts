// kit/mail-door · auto-reply policy — «a receipt is not mail» (MAIL-AUTO-REPLY-INVARIANT · CEO 12-12 15:4x).
//
// S: 24h — automatic ping-pong 4,361 rows (longest chain 545 · MK ↔ UX organ receipts) · self loops 809 · templates 1,604.
// C: the store judgement (MsgStore.consumeDoorResponse · #45657) carried its kind names as TypeScript regex literals, folded only
//    kind=wake self mail (TC → TC 592 stayed) and rang no bell for the self mail it did fold.
// A: ONE table (graphs/policies/mail-auto-reply.yaml) read here and by the store for every door: which kinds are answers ·
//    rejections · wakes, and whether any non-ask self mail of a door is a wake (bell) instead of a row.
// 세 얼굴: 관측 = msg_receipts rows (accepted · rejected · evidence = the answer) ⊕ the seat bell ⊕ debug.log('msg','msg.auto-reply.*') ·
// 판단 근거 = this table ⊕ door ⊕ replyTo ⊕ the original row's door (never the body) · 수복과 인계 = the original's sender reads the
// receipt on its own mail (eln msg receipts) · the bell wakes the self-poster.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

export const MAIL_AUTO_REPLY_FILE = join(import.meta.dir, '../../../graphs/policies/mail-auto-reply.yaml');

export interface AutoReplyPolicy {
  readonly replyKinds: ReadonlySet<string>;
  readonly rejectionKinds: ReadonlySet<string>;
  readonly wakeKinds: ReadonlySet<string>;
  readonly selfWake: boolean;
  readonly problems: readonly string[];
}
/** A missing / malformed table folds nothing (fail toward «deliver as written»). */
export const AUTO_REPLY_OFF: AutoReplyPolicy = { replyKinds: new Set(), rejectionKinds: new Set(), wakeKinds: new Set(), selfWake: false, problems: [] };

const kinds = (v: unknown): Set<string> => new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => x.trim().toLowerCase()).filter(Boolean) : []);

/** Pure: the policy from the parsed YAML. */
export function autoReplyPolicyFrom(raw: unknown): AutoReplyPolicy {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  if (!o) return { ...AUTO_REPLY_OFF, problems: ['not a mapping'] };
  if (o.schema !== 'mail-auto-reply/1') return { ...AUTO_REPLY_OFF, problems: ['schema must be mail-auto-reply/1'] };
  return { replyKinds: kinds(o.reply_kinds), rejectionKinds: kinds(o.rejection_kinds), wakeKinds: kinds(o.wake_kinds), selfWake: o.self_wake === true, problems: [] };
}

const mtime = (f: string): number | null => { try { return statSync(f).mtimeMs; } catch { return null; } };
let cache: { stamp: string; policy: AutoReplyPolicy } | null = null;
/** The policy in force (cached by mtime · unreadable = off). */
export function readAutoReplyPolicy(file: string = MAIL_AUTO_REPLY_FILE): AutoReplyPolicy {
  const stamp = `${file}@${mtime(file)}`;
  if (cache && cache.stamp === stamp) return cache.policy;
  let policy: AutoReplyPolicy;
  try { policy = autoReplyPolicyFrom(parseYaml(readFileSync(file, 'utf8'))); } catch { policy = { ...AUTO_REPLY_OFF, problems: ['unreadable'] }; }
  cache = { stamp, policy };
  return policy;
}
