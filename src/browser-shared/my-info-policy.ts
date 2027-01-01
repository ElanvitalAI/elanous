import policy from '../../graphs/policies/my-info.yaml';
export const myInfoPolicy = policy as {
  version: number;
  limits: { profiles: number; profile_name: number; profile_id: number; value: number; payload_bytes: number; cli_timeout_ms: number };
  profiles: { id: string; ko: string; en: string }[];
  groups: Record<string, { ko: string; en: string; status: string }>;
  fields: Record<string, { ko: string; en: string; max: number }>;
};
export const MY_INFO_PREFIX = 'my-info:';
export const isMyInfoId = (id: string): boolean => id.startsWith(MY_INFO_PREFIX);
export const myInfoRefusal = 'This value cannot be kept in My details.';
export function oneLine(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim();
}
export function validProfile(id: unknown): id is string { return typeof id === 'string' && id.length <= myInfoPolicy.limits.profile_id && /^[a-z][a-z0-9_-]*$/.test(id); }
function luhn(digits: string): boolean {
  let sum = 0, double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (double) { n *= 2; if (n > 9) n -= 9; }
    sum += n; double = !double;
  }
  return sum % 10 === 0;
}
/** A flat number, a Seoul phone number (nine digits) and a postal code look like a card's check digits or an old passport number. */
const SHORT_NUMBER_FIELDS = new Set(['contact.phone', 'contact.postal_code', 'contact.address', 'contact.address_detail', 'company.business_number']);
export function forbiddenShape(value: string, field = ''): boolean {
  const text = oneLine(value).normalize('NFKC');
  const compact = text.replace(/(?<=\d)[\s-]+(?=\d)/g, '');
  for (const match of compact.matchAll(/(?:\d[ -]*){13,19}/g)) {
    const digits = match[0].replace(/\D/g, '');
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return true;
  }
  for (const match of compact.matchAll(/(?<!\d)(\d{2})[ -]?(\d{2})[ -]?(\d{2})[ -]?([1-8])[ -]?((?:\d[ -]?){6})(?!\d)/g)) {
    const yy = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
    const year = (Number(match[4]) <= 2 || Number(match[4]) === 5 || Number(match[4]) === 6 ? 1900 : 2000) + yy;
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day) return true;
  }
  return (!SHORT_NUMBER_FIELDS.has(field) && /^(?:\d{3,4}|\d{9})$/.test(compact)) || /\b[A-Z]{1,2}[ -]?\d{6,9}\b/i.test(compact)
    || (/^[A-Z0-9]{9}$/.test(compact) && /[A-Z]/.test(compact) && /\d/.test(compact))
    || /password|passwd|비밀번호/i.test(text)
    || (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) && text.length >= 8 && !/\s/.test(text) && /[a-z]/.test(text) && /[A-Z]/.test(text) && /\d/.test(text) && /[^\p{L}\p{N}]/u.test(text));
}
export function checkedValue(field: unknown, raw: unknown): string {
  if (typeof field !== 'string' || !Object.hasOwn(myInfoPolicy.fields, field) || typeof raw !== 'string') throw Error(myInfoRefusal);
  const value = oneLine(raw);
  if (!value || value.length > Math.min(myInfoPolicy.fields[field]!.max, myInfoPolicy.limits.value)) throw Error(myInfoRefusal);
  // Travel identifiers have deliberate formats: do not disable the forbidden-shape guard
  // for names, nor allow arbitrary text (including card data) into identifier slots.
  if (field === 'travel.passport_number' || field === 'travel.frequent_flyer') {
    if (!/^[A-Za-z0-9-]{5,20}$/.test(value) || !/\d/.test(value) || forbiddenShape(value.replace(/[A-Za-z]/g, ''), 'contact.phone')) throw Error(myInfoRefusal);
  } else if (field === 'travel.passport_expiry' || field === 'contact.birth_date') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw Error(myInfoRefusal);
    const date = new Date(value + 'T00:00:00Z');
    if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== value || (field === 'contact.birth_date' && date.valueOf() > Date.now())) throw Error(myInfoRefusal);
  } else if (forbiddenShape(value, field)) throw Error(myInfoRefusal);
  return value;
}
export function withoutMyInfo<T>(secrets: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(secrets).filter(([id]) => !isMyInfoId(id)));
}
/** This validator also runs at the storage door, independently of the settings caller. */
export function checkedProfilePayload(raw: string): string {
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > myInfoPolicy.limits.payload_bytes) throw Error(myInfoRefusal);
  const p: unknown = JSON.parse(raw);
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw Error(myInfoRefusal);
  const record = p as { name?: unknown; fields?: unknown };
  if (Object.keys(record).some(k => k !== 'name' && k !== 'fields') || typeof record.name !== 'string' || !record.fields || typeof record.fields !== 'object' || Array.isArray(record.fields)) throw Error(myInfoRefusal);
  const name = oneLine(record.name);
  if (!name || name.length > myInfoPolicy.limits.profile_name || forbiddenShape(name)) throw Error(myInfoRefusal);
  const fields = Object.fromEntries(Object.entries(record.fields).map(([field, value]) => [field, checkedValue(field, value)]));
  return JSON.stringify({ name, fields });
}
export function assertNotMyInfoId(id: string): void {
  if (isMyInfoId(id)) throw Error('My details are available only in desktop Settings.');
}
