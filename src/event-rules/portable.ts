import { createHash } from 'node:crypto';
import { checkMore } from './more/index.js';
import { RULE_ACTIONS, RULE_INSIDE, RULE_TARGETS, RULE_TRIGGERS, RULE_WAYS, type EventRule, type EventRuleInput, type EventRuleStore } from './store.js';

const MAX_BYTES = 1_000_000; // not-policy: maximum portable file size in bytes
const keys = ['name', 'trigger', 'proof', 'fields', 'action', 'place', 'way', 'inside', 'target', 'results', 'sentence', 'question', 'tell', 'lateMinutes', 'more', 'lang'] as const;
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = (value: string): string => createHash('sha256').update(value).digest('hex');
export class PortableError extends Error {}
function fields(value: Record<string, unknown>, allowed: readonly string[], at: string): void {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new PortableError(`Unknown field: ${at}${key}`);
  for (const key of allowed) if (!Object.hasOwn(value, key)) throw new PortableError(`Missing field: ${at}${key}`);
}
export function exportRules(rules: readonly EventRule[]): string {
  // These rules require configuration that this format does not carry. Never silently
  // export a rule that cannot be restored, nor export a mailbox connection or address.
  if (rules.some(rule => rule.trigger === 'mail' || rule.action === 'run')) throw new PortableError('Mail and configured action rules are not supported by this file format');
  const settings = rules.map(({ name, trigger, proof, fields, action, place, way, inside, target, results, sentence, question, tell, lateMinutes, more, lang }) =>
    ({ name, trigger, proof, fields, action, place, way, inside, target, results, sentence, question, tell, lateMinutes, more: { ...(more.late !== undefined ? { late: more.late } : {}), ...(more.open ? { open: more.open } : {}), ...(more.stateField ? { stateField: more.stateField } : {}) }, lang }));
  const payload = JSON.stringify({ version: 1, rules: settings }); // not-policy: format version
  const file = JSON.stringify({ payload, checksum: digest(payload) });
  if (Buffer.byteLength(file, 'utf8') > MAX_BYTES) throw new PortableError('File exceeds 1 MB');
  return file;
}
/** Parse and validate the entire file before any selection is applied. */
export function readRules(file: unknown, store: EventRuleStore): EventRuleInput[] {
  if (typeof file !== 'string') throw new PortableError('File must be text');
  if (Buffer.byteLength(file, 'utf8') > MAX_BYTES) throw new PortableError('File exceeds 1 MB');
  let envelope: unknown;
  try { envelope = JSON.parse(file); } catch { throw new PortableError('File is not valid JSON'); }
  if (!object(envelope)) throw new PortableError('File must be an object');
  fields(envelope, ['payload', 'checksum'], '');
  if (typeof envelope.payload !== 'string' || typeof envelope.checksum !== 'string' || digest(envelope.payload) !== envelope.checksum) throw new PortableError('File checksum does not match');
  let payload: unknown;
  try { payload = JSON.parse(envelope.payload); } catch { throw new PortableError('Payload is not valid JSON'); }
  if (!object(payload)) throw new PortableError('Payload must be an object');
  fields(payload, ['version', 'rules'], 'payload.');
  if (payload.version !== 1 || !Array.isArray(payload.rules)) throw new PortableError('Unsupported file version or rules'); // not-policy: format version
  return payload.rules.map((entry, index) => {
    if (!object(entry)) throw new PortableError(`Rule ${index}: expected object`);
    fields(entry, keys, `rules[${index}].`);
    if (!object(entry.more)) throw new PortableError(`Rule ${index}: invalid more`);
    for (const key of Object.keys(entry.more)) if (key !== 'late' && key !== 'open' && key !== 'stateField') throw new PortableError(`Unknown field: rules[${index}].more.${key}`);
    const strings = ['name', 'place', 'sentence', 'question'];
    if (strings.some(key => typeof entry[key] !== 'string') || !Array.isArray(entry.fields) || !entry.fields.every(v => typeof v === 'string') || !Array.isArray(entry.tell) || !entry.tell.every(v => typeof v === 'string')) throw new PortableError(`Rule ${index}: invalid text or fields`);
    if (!RULE_TRIGGERS.includes(entry.trigger as never) || !RULE_ACTIONS.includes(entry.action as never) || !RULE_WAYS.includes(entry.way as never) || !RULE_INSIDE.includes(entry.inside as never) || !RULE_TARGETS.includes(entry.target as never) || !['key', 'signed'].includes(entry.proof as string) || !['en', 'ko'].includes(entry.lang as string) || typeof entry.results !== 'boolean' || !Number.isSafeInteger(entry.lateMinutes) || (entry.lateMinutes as number) <= 0 || (entry.lateMinutes as number) > store.policy.ask_minutes) throw new PortableError(`Rule ${index}: invalid setting or unknown action`);
    const input = entry as unknown as EventRuleInput;
    try { checkMore(input.more, store.policy.ask_minutes); store.validate(input); } catch { throw new PortableError(`Rule ${index}: invalid settings`); }
    return input;
  });
}
