import { parse } from 'yaml';
import policy from '../../graphs/policies/one-box-units.yaml';
import type { OneBoxSource } from './index';

const unitPolicy = (typeof policy === 'string' ? parse(policy) : policy) as { units: Record<string, { dimension: string; factor: number; aliases: string[] }> };
const units = Object.entries(unitPolicy.units);
const cities: Record<string, string> = {
  '시드니': 'Australia/Sydney', sydney: 'Australia/Sydney', '서울': 'Asia/Seoul', seoul: 'Asia/Seoul',
  '도쿄': 'Asia/Tokyo', tokyo: 'Asia/Tokyo', '뉴욕': 'America/New_York', 'new york': 'America/New_York',
  '런던': 'Europe/London', london: 'Europe/London', '파리': 'Europe/Paris', paris: 'Europe/Paris',
  '로스앤젤레스': 'America/Los_Angeles', 'los angeles': 'America/Los_Angeles',
};
const formatted = (n: number) => String(Number(n.toPrecision(15))); // not-policy: suppress floating-point display noise.

function parts(date: Date, zone: string): Record<string, number> {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return Object.fromEntries(fmt.formatToParts(date).filter(p => p.type !== 'literal').map(p => [p.type, Number(p.value)]));
}
function wallMs(p: Record<string, number>): number {
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!);
}
function cityTime(query: string, now: Date, localZone: string): string | null {
  const match = /^(.+?)\s+(\d{1,2})(?::(\d{2})|시(?:\s*(\d{1,2})분)?)$/.exec(query);
  if (!match) return null;
  const zone = cities[match[1]!.toLowerCase()];
  const hour = Number(match[2]); const minute = Number(match[3] ?? match[4] ?? 0);
  if (!zone || hour > 23 || minute > 59) return null;
  const today = parts(now, zone);
  const desired = { ...today, hour, minute };
  const target = wallMs(desired);
  let instant = target;
  // not-policy: iterative offset correction handles platform DST offsets.
  for (let i = 0; i < 4; i++) instant += target - wallMs(parts(new Date(instant), zone));
  if (wallMs(parts(new Date(instant), zone)) !== target) return null; // nonexistent DST wall time
  const local = parts(new Date(instant), localZone);
  const days = Math.round((Date.UTC(local.year!, local.month! - 1, local.day!) - Date.UTC(today.year!, today.month! - 1, today.day!)) / 86400000);
  const clock = `${String(local.hour).padStart(2, '0')}:${String(local.minute).padStart(2, '0')}`;
  return days === 0 ? clock : `${clock} (${days > 0 ? '+' : ''}${days} day)`;
}

/** Local calculation; unknown or ambiguous inputs never become a result. */
export function calculate(query: string, now = new Date(), localZone = Intl.DateTimeFormat().resolvedOptions().timeZone): string | null {
  const input = query.trim();
  if (input.length > 128) return null; // not-policy: bound parsing while typing.
  try {
    const city = cityTime(input, now, localZone);
    if (city !== null) return city;
    const conversion = /^(\d+(?:\.\d+)?)\s*([^\d\s]+)\s*(?:to|in|으로|로|=)?\s+([^\d\s]+)$/i.exec(input);
    if (conversion) {
      const from = units.find(([, u]) => u.aliases.includes(conversion[2]!));
      const to = units.find(([, u]) => u.aliases.includes(conversion[3]!));
      if (!from || !to || from[1].dimension !== to[1].dimension) return null;
      return `${formatted(Number(conversion[1]) * from[1].factor / to[1].factor)} ${to[0]}`;
    }
    let text = input.replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-');
    if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(text) || /^\d{2,3}-\d{3,4}-\d{4}$/.test(text) || /^\d+(?:\.\d+){2,}$/.test(text)) return null;
    if (!/[+*/^%만억-]/.test(text)) return null;
    if (!/^[\d.\s()+*/^%만억-]+$/.test(text)) return null;
    const tokens = text.match(/(?:\d+(?:\.\d+)?|[()+*/^%만억-])|\S/g) ?? [];
    let at = 0;
    const atom = (): number => {
      const token = tokens[at++];
      if (token === '(') { const value = sum(); if (tokens[at++] !== ')') throw new Error('bracket'); return value; }
      if (token === '-') return -atom();
      if (!token || !/^\d+(?:\.\d+)?$/.test(token)) throw new Error('number');
      let value = Number(token);
      if (tokens[at] === '만' || tokens[at] === '억') {
        const scale = tokens[at++] === '만' ? 10000 : 100000000; // not-policy: Korean place values.
        value *= scale;
        // A smaller 만 component may follow 억, as in 1억 2만.
        if (scale === 100000000 && /^\d+(?:\.\d+)?$/.test(tokens[at] ?? '') && tokens[at + 1] === '만') {
          value += Number(tokens[at]) * 10000; // not-policy: Korean place value.
          at += 2;
        }
      }
      while (tokens[at] === '%') { at++; value /= 100; } // not-policy: percent is one hundredth.
      return value;
    };
    const power = (): number => { const left = atom(); if (tokens[at] === '^') { at++; return left ** power(); } return left; };
    const product = (): number => {
      let value = power();
      while (tokens[at] === '*' || tokens[at] === '/') { const op = tokens[at++]; const rhs = power(); if (op === '/' && rhs === 0) throw new Error('division by zero'); value = op === '*' ? value * rhs : value / rhs; }
      return value;
    };
    const sum = (): number => {
      let value = product();
      while (tokens[at] === '+' || tokens[at] === '-') { const op = tokens[at++]; const rhs = product(); value = op === '+' ? value + rhs : value - rhs; }
      return value;
    };
    const value = sum();
    return at !== tokens.length || !Number.isFinite(value) ? null : formatted(value);
  } catch { return null; }
}

export const calcSource: OneBoxSource = { handlesCalculations: true, rows(query) {
  const answer = calculate(query);
  return answer === null ? [] : [{ id: 'calculation', kind: 'command', title: answer, detail: '', action: { type: 'copy', text: answer } }];
} };
