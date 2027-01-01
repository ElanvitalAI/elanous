import { readFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { parse } from 'yaml';
import { runtimeRoot } from '../instance/cli-bin.js';

export interface AppRule {
  id: string;
  when: Record<string, unknown>;
  choose: Record<string, unknown>;
  limits: string;
  cost: string[];
  leave_when: string;
  why: { ko: string; en: string };
  card: string;
}

/** Read the shipped rules and reject reasons or references that cannot be shown. */
export function loadAppRules(root = runtimeRoot()): AppRule[] {
  const doc: unknown = parse(readFileSync(join(root, 'graphs/policies/app-build-rules.yaml'), 'utf8'));
  if (!doc || typeof doc !== 'object' || !('rules' in doc) || !Array.isArray(doc.rules) || !doc.rules.length) throw new Error('App rules must be a nonempty list');
  const seen = new Set<string>();
  for (const item of doc.rules) {
    if (!item || typeof item !== 'object') throw new Error('Invalid app rule');
    const rule = item as AppRule;
    if (typeof rule.id !== 'string' || !rule.id.trim() || seen.has(rule.id)) throw new Error(`Invalid or duplicate rule id: ${rule.id}`);
    seen.add(rule.id);
    for (const lang of ['ko', 'en'] as const) {
      const reason = rule.why?.[lang];
      if (typeof reason !== 'string' || !/^[^.!?\n]+[.!?]$/u.test(reason.trim())) throw new Error(`${rule.id}: expected one ${lang} reason sentence`);
    }
    if (typeof rule.card !== 'string' || !/^[a-z0-9-]+$/u.test(rule.card)) throw new Error(`${rule.id}: invalid card ${rule.card}`);
    const parts = rule.card.split('/');
    const pack = parts.length === 2 ? parts[0]! : 'system-architecture-public';
    const id = parts.at(-1)!;
    const manifest = JSON.parse(readFileSync(join(root, 'packs', pack, 'knowledge-pack.json'), 'utf8')) as { content?: { path?: string }[] };
    if (!manifest.content?.some(entry => typeof entry.path === 'string' && basename(entry.path, '.json') === id)) throw new Error(`${rule.id}: missing card ${rule.card}`);
  }
  const rules = doc.rules as AppRule[];
  for (const rule of rules) {
    if (!rule.when || typeof rule.when !== 'object' || Array.isArray(rule.when) || !rule.choose || typeof rule.choose !== 'object' || Array.isArray(rule.choose) ||
        Object.values(rule.when).some(values => !Array.isArray(values) || values.length === 0 || values.some(value => typeof value !== 'string')) ||
        typeof rule.limits !== 'string' || !rule.limits.trim() || typeof rule.leave_when !== 'string' || !rule.leave_when.trim() ||
        !Array.isArray(rule.cost) || rule.cost.some(value => typeof value !== 'string')) throw new Error(`${rule.id}: invalid rule shape`);
    const allowedWhen: Record<string, string[]> = { audience: ['self', 'link', 'public'], storage: ['none', 'records', 'personal', 'sensitive'], money: ['no', 'yes'], availability: ['while-on', 'always'], crowd: ['tens', 'thousands', 'burst'] };
    const allowedChoose: Record<string, readonly unknown[]> = { refuse: [true], form: ['one-page', 'static-site', 'service-file', 'service-worker', 'service-managed'], sign_in: ['none', 'link', 'members'], database: ['none', 'file', 'managed'], step: ['a', 'c'], place: ['own-computer', 'joined-computer'], always_on: [true, false], queue: [true, false], cache: [true, false] };
    if (!Object.keys(rule.when).length || Object.entries(rule.when).some(([key, values]) => !allowedWhen[key] || (values as string[]).some(value => !allowedWhen[key]!.includes(value))) ||
        !Object.keys(rule.choose).length || Object.entries(rule.choose).some(([key, value]) => !allowedChoose[key]?.includes(value)) ||
        rule.cost.some(value => !['storage', 'traffic', 'AI', 'outside-account'].includes(value)) || /\d/u.test(rule.limits)) throw new Error(`${rule.id}: invalid rule values`);
  }
  for (let i = 0; i < rules.length; i++) for (let j = i + 1; j < rules.length; j++) {
    const a = rules[i]!; const b = rules[j]!;
    const overlap = Object.keys(a.when).every(key => !(key in b.when) ||
      (a.when[key] as string[]).some(value => (b.when[key] as string[]).includes(value)));
    const field = Object.keys(a.choose).find(key => key in b.choose);
    if (overlap && field) throw new Error(`Conflicting app rules: ${a.id} and ${b.id} choose ${field}`);
  }
  return rules;
}
