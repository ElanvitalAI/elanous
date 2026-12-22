// Audit the declared detector/first-aid pairs; existing organs still own detection and repair.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { moveCase, openCase, readCases } from '../case-ledger/index.js';

export const CATALOG_DOMAIN = 'immune-catalog';
const record = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const names = (v: unknown): boolean => Array.isArray(v) && v.length > 0 && v.every(text);

export function catalogGaps(immune: unknown, chaos: unknown): { id: string; missing: string[] }[] {
  const rows = record(immune).antigens;
  const monkeys = record(chaos).monkeys;
  // An unreadable/empty universe is not zero gaps. Do not resolve existing cases on it.
  if (!Array.isArray(rows) || !rows.length || !Array.isArray(monkeys) || !monkeys.length) {
    throw new Error('Antigen and chaos catalogs must be nonempty arrays');
  }
  const gaps = new Map<string, Set<string>>();
  const add = (id: string, field: string) => { if (!gaps.has(id)) gaps.set(id, new Set()); gaps.get(id)!.add(field); };
  const ids = new Set<string>();
  rows.forEach((value, index) => {
    const row = record(value);
    const id = text(row.id) ? row.id : `invalid-row-${index}`;
    if (!text(row.id)) add(id, 'id');
    if (ids.has(id)) add(id, 'duplicate-id');
    ids.add(id);
    for (const field of ['zone', 'normal', 'door', 'owner']) if (!text(row[field])) add(id, field);
    const aid = record(row.first_aid);
    for (const field of ['action', 'undo']) if (!text(aid[field])) add(id, `first_aid.${field}`);
    if (!['auto', 'signal-only'].includes(String(aid.grade))) add(id, 'first_aid.grade');
  });
  for (const value of monkeys) {
    const monkey = record(value);
    if (monkey.antigen === undefined) continue;
    const id = text(monkey.antigen) ? monkey.antigen : `invalid-monkey-${String(monkey.id)}`;
    if (!ids.has(id)) add(id, 'catalog-entry');
    // Chaos doors are injectors, not catalog detector doors. A missing replay stays a chaos gap.
    for (const field of ['detect_by', 'heal_by']) {
      if (!names(record(monkey.expect)[field])) add(id, `chaos.${field}`);
    }
  }
  return [...gaps].map(([id, missing]) => ({ id, missing: [...missing] }));
}

export function runCatalogPatrol(p: {
  stateRoot: string; now: Date; by: string; policyDir?: string;
  post: (key: string, to: string, body: string) => number | string | null;
}) {
  const dir = p.policyDir ?? resolve(import.meta.dir, '../../../graphs/policies');
  const immune = parse(readFileSync(join(dir, 'immune.yaml'), 'utf8'));
  const chaos = parse(readFileSync(join(dir, 'chaos-monkeys.yaml'), 'utf8'));
  const policy = record(record(immune).catalog_patrol);
  if (!text(policy.owner) || typeof policy.case_sla_min !== 'number' || !Number.isFinite(policy.case_sla_min)) {
    throw new Error('Invalid catalog_patrol policy');
  }
  const slaMin = Math.max(1, policy.case_sla_min);
  const gaps = catalogGaps(immune, chaos);
  const before = readCases(p.stateRoot, CATALOG_DOMAIN);
  const handedOff: string[] = [];
  for (const gap of gaps) {
    const why = `Antigen ${gap.id} has no complete detector/first-aid pair: ${gap.missing.join(', ')}`;
    const row = openCase(p.stateRoot, { domain: CATALOG_DOMAIN, id: gap.id, subject: gap.id,
      owner: policy.owner, slaMin, by: p.by, why, meta: { missing: gap.missing },
    }, p.now);
    if (!row || row.state === 'escalated') continue;
    // Failed delivery stays detected and retries next patrol; successful handoff is recorded once.
    const key = `immune-catalog:${gap.id}:${row.detectedAt}`;
    if (p.post(key, row.owner, `${why}. Restore the catalog pair and rerun the Guardian patrol.`) === null) continue;
    if (moveCase(p.stateRoot, CATALOG_DOMAIN, gap.id, 'escalated', { by: p.by, why, refs: [key] }, p.now)) handedOff.push(gap.id);
  }
  for (const row of before) {
    if (row.state !== 'resolved' && !gaps.some(gap => gap.id === row.id)) {
      moveCase(p.stateRoot, CATALOG_DOMAIN, row.id, 'resolved', { by: p.by, why: 'Catalog detector/first-aid pairs are complete' }, p.now);
    }
  }
  return { unpaired: gaps.length, gaps, handedOff };
}
