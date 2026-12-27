import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

export type PolicyFile = 'judging.yaml' | 'judge-standards.yaml';
export type RuleReads = Record<string, string>;
type Documents = Record<PolicyFile, Record<string, unknown>>;
type Scope = { root?: string; reads: RuleReads; allowed?: ReadonlySet<string>; violation?: string };
const scopes = new AsyncLocalStorage<Scope>();
const files: readonly PolicyFile[] = ['judging.yaml', 'judge-standards.yaml'];

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return ['array', value.map(canonical)];
  if (value && typeof value === 'object') return ['object', Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => [k, canonical(v)])];
  if (typeof value === 'number') return ['number', Object.is(value, -0) ? '-0' : String(value)];
  if (typeof value === 'bigint') return ['bigint', value.toString()];
  return [value === null ? 'null' : typeof value, value ?? null];
};
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const sectionHash = (doc: Record<string, unknown>, section: string) => hash(Object.hasOwn(doc, section) ? ['present', doc[section]] : ['absent']);
const key = (file: PolicyFile, section: string) => `${file}:${section}`;
const WHOLE = '\u0000whole';

export function policyDocuments(root: string): Documents {
  return Object.fromEntries(files.map(file => {
    const doc: unknown = parse(readFileSync(join(root, 'graphs/policies', file), 'utf8'));
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error(`Unreadable policy ${file}`);
    return [file, doc];
  })) as Documents;
}
const snapshotDigests = new WeakMap<Documents, Map<string, string>>();
function snapshotDigest(docs: Documents, file: PolicyFile, section: string): string {
  let memo = snapshotDigests.get(docs);
  if (!memo) { memo = new Map(); snapshotDigests.set(docs, memo); }
  const name = key(file, section);
  let digest = memo.get(name);
  if (digest === undefined) {
    digest = section === WHOLE ? hash(['whole', docs[file]]) : sectionHash(docs[file], section);
    memo.set(name, digest);
  }
  return digest;
}

/** Parse through this door so reads, including missing properties, are recorded by the loader itself. */
export function readPolicy(file: PolicyFile, path: string): unknown {
  const scope = scopes.getStore();
  const actual = scope?.root ? join(scope.root, 'graphs/policies', file) : path;
  let doc: unknown;
  try {
    doc = parse(readFileSync(actual, 'utf8'));
    if (scope && (!doc || typeof doc !== 'object' || Array.isArray(doc))) throw new Error(`Invalid policy ${file}`);
  } catch (error) {
    if (scope) scope.violation = `unreadable ${file}`;
    throw error;
  }
  if (!scope || !doc || typeof doc !== 'object' || Array.isArray(doc)) return doc;
  const record = (target: Record<string, unknown>, property: string) => {
    const name = key(file, property);
    scope.reads[name] = property === WHOLE ? hash(['whole', target]) : sectionHash(target, property);
    if (scope.allowed && !scope.allowed.has(name)) {
      scope.violation = name;
      throw new Error(`Policy section outside PR facts identity: ${name}`);
    }
  };
  return new Proxy(doc as Record<string, unknown>, {
    get(target, property, receiver) {
      if (typeof property === 'string') record(target, property);
      return Reflect.get(target, property, receiver);
    },
    has(target, property) {
      if (typeof property === 'string') record(target, property);
      return Reflect.has(target, property);
    },
    ownKeys(target) {
      record(target, WHOLE);
      return Reflect.ownKeys(target);
    },
    getOwnPropertyDescriptor(target, property) {
      if (typeof property === 'string') {
        record(target, property);
      }
      return Reflect.getOwnPropertyDescriptor(target, property);
    },
  });
}

export function withRuleReads<T>(root: string | undefined, run: () => T, allowed?: ReadonlySet<string>): T {
  const parent = scopes.getStore();
  const permitted = parent?.allowed && allowed ? new Set([...allowed].filter(k => parent.allowed!.has(k))) : allowed ?? parent?.allowed;
  const child: Scope = { root: root ?? parent?.root, reads: {}, allowed: permitted };
  const finish = () => {
    if (!parent) return;
    Object.assign(parent.reads, child.reads);
    if (child.violation) parent.violation = child.violation;
  };
  return scopes.run(child, () => {
    try {
      const result = run();
      if (result instanceof Promise) return result.finally(finish) as T;
      finish();
      return result;
    } catch (error) { finish(); throw error; }
  });
}
export function currentRuleReads(): RuleReads | null {
  const scope = scopes.getStore();
  return scope && !scope.violation ? { ...scope.reads } : null;
}
export function currentRuleRoot(): string | undefined { return scopes.getStore()?.root; }
export function currentRuleViolation(): string | undefined { return scopes.getStore()?.violation; }
export function invalidateRuleReads(reason: string): void {
  const scope = scopes.getStore();
  if (scope) scope.violation = reason;
}
/** Memoized loaders replay their actual reads into each consumer's scope. */
export function replayRuleReads(reads: RuleReads): void {
  const scope = scopes.getStore();
  if (!scope) return;
  for (const [name, digest] of Object.entries(reads)) {
    scope.reads[name] = digest;
    if (scope.allowed && !scope.allowed.has(name)) {
      scope.violation = name;
      throw new Error(`Policy section outside PR facts identity: ${name}`);
    }
  }
}
export function captureRuleReads<T>(run: () => T): { value: T; reads: RuleReads } {
  const parent = scopes.getStore();
  const child: Scope = { root: parent?.root, reads: {}, allowed: parent?.allowed };
  const value = scopes.run(child, run);
  if (child.violation && parent) parent.violation = child.violation;
  replayRuleReads(child.reads);
  return { value, reads: child.reads };
}
export function withRecordedRuleReads<T>(reads: RuleReads, run: () => T): T {
  return scopes.run({ reads: { ...reads } }, run);
}

export function readsMatch(reads: unknown, docs: Documents): reads is RuleReads {
  if (!reads || typeof reads !== 'object' || Array.isArray(reads)) return false;
  return Object.entries(reads).every(([name, digest]) => {
    const split = name.indexOf(':');
    const file = name.slice(0, split) as PolicyFile, section = name.slice(split + 1);
    return split > 0 && files.includes(file) && !!section && typeof digest === 'string' && snapshotDigest(docs, file, section) === digest;
  });
}

/** The widest set an unrecorded row may have read: every section written now, and the absent ones a loader asks for. */
export function allRuleReads(docs: Documents): RuleReads {
  return Object.fromEntries([...[...serverRuleSections].map(name => { const i = name.indexOf(':'); return [name, snapshotDigest(docs, name.slice(0, i) as PolicyFile, name.slice(i + 1))] as const; }), ...files.flatMap(file => Object.keys(docs[file]).filter(section => !['pr_facts_cache', 'postland_review', 'live_proof'].includes(section)).map(section => [key(file, section), snapshotDigest(docs, file, section)] as const))]);
}
export function policySnapshotHash(docs: Documents): string { return hash(files.map(file => [file, docs[file]])); }

// These are the top-level accesses in loadSimEvidencePolicy and parseJudgeStandards, the loaders reached by the worker.
// A new loader access must join this identity before a worker is allowed to publish a result.
export const serverRuleSections = new Set([
  key('judging.yaml', 'sim_evidence'),
  ...['criteria', 'veto', 'security4', 'ladder', 'version', 'evidence_standard', 'receipt_validity', 'sign_refusal']
    .map(section => key('judge-standards.yaml', section)),
]);
export function serverRulesHash(root: string): string {
  const docs = policyDocuments(root);
  return hash([...serverRuleSections].sort().map(name => {
    const i = name.indexOf(':');
    return [name, sectionHash(docs[name.slice(0, i) as PolicyFile], name.slice(i + 1))];
  }));
}
export async function guardServerRules<T>(root: string, run: () => Promise<T>): Promise<T> {
  return withRuleReads(root, async () => {
    const result = await run();
    const violation = currentRuleViolation();
    if (violation) throw new Error(`Policy section outside PR facts identity: ${violation}`);
    return result;
  }, serverRuleSections);
}

