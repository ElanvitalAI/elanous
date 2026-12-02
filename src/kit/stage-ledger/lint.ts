// kit/stage-ledger/lint — STAGE-LEDGER-1TO1 «단계 ↔ 원장 ↔ 주인 1:1:1» (joins `eln federation lint`).
// S: the stage chain (공급 → … → 레일 · graphs/policies/stage-ledger/chain.yaml) keeps one ledger · one door · one owner per stage
//    (내부 문서 `FEDERATION-SHARED-STATE` §3a); stage YAMLs declare owner · door · paths next to it, and the liaison map's
//    rnr A names each stage's owner.
// C: nothing compared the two — a stage YAML could name an owner the R&R map does not, two YAMLs could share one ledger, a door
//    could be a list (two doors), and «how many stages have a ledger yet» was a hand count.
// Q: does every declared stage ledger agree with the liaison map, and how far is the chain covered?
// A: `lintStageLedgers` (pure) — errors: owner ≠ rnr A · the same stage / ledger twice · a door that is not one address · a YAML
//    outside the chain · a broken YAML or chain (fail-closed); warnings: a chain stage with no YAML yet (원장 미선언) · the A's
//    action_rights.ledgers missing `stage-ledger/<id>`. It also returns one row per chain stage (stage · owner · ledger · doors ·
//    paths · sidePaths) — the 21:00 retro table's «원장 · 문 수 · 옆문» columns read these rows.
//
// 세 얼굴: 관측 = `eln federation lint` (stage-ledger-* findings ⊕ the «단계 원장 1:1:1» summary line) / 판단 근거 = chain.yaml ⊕
//          the stage YAML heads ⊕ liaison-map rnr A / 수복과 인계 = a red finding names the file and the field to fix (the stage YAML
//          follows the liaison map's A, or the A changes by an R&R decision) · a missing ledger stays a warning until its cell lands.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { parseStagePolicy } from './index.js';

export const STAGE_CHAIN_FILE = 'chain.yaml';
export const stagePolicyDir = (root = resolve(import.meta.dir, '../../..')): string => join(root, 'graphs', 'policies', 'stage-ledger');

export interface StageLedgerFinding { readonly level: 'error' | 'warning'; readonly code: string; readonly message: string }
/** One stage-ledger YAML as read: its file name and the parsed document, or why it could not be read. */
export interface StagePolicyFile { readonly file: string; readonly doc?: unknown; readonly error?: string }
/** The liaison map's view of one stage (rnr.domains.<name> with kind stage): its A list and A's declared ledgers. */
export interface LiaisonStageFacts { readonly A: readonly string[]; readonly ledgers: readonly string[] }
export interface StageLedgerLintInput {
  readonly chain: StagePolicyFile;
  readonly policies: readonly StagePolicyFile[];
  /** liaison stage name → facts (only `kind: stage` domains). */
  readonly liaison: ReadonlyMap<string, LiaisonStageFacts>;
}
/** One row per chain stage — declared = a YAML exists (owner · door from it) · otherwise the owner is the liaison A. */
export interface StageLedgerRow {
  readonly stage: string; readonly liaison: string; readonly owner: string; readonly declared: boolean;
  /** The stage's ledger (relative to the state root) — null when no YAML declares it. */
  readonly ledger: string | null;
  /** How many doors the YAML declares (1 = one door) — 0 when undeclared. */
  readonly doors: number;
  /** The YAML's path ids minus the catch-all (the ways a request reaches the door). */
  readonly paths: readonly string[];
  /** paths minus the door owner's own (the first row) — side doors turned into requests. */
  readonly sidePaths: number;
}
export interface StageLedgerLintResult { readonly findings: StageLedgerFinding[]; readonly rows: StageLedgerRow[] }

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const up = (v: unknown): string => (typeof v === 'string' ? v.trim().toUpperCase() : '');
export const stageLedgerRel = (stage: string): string => `stage-ledger/${stage}.jsonl`;

/** Parse chain.yaml → [{ id, liaison }] (errors = fail-closed). */
function parseChain(f: StagePolicyFile, err: (code: string, msg: string) => void): { id: string; liaison: string }[] {
  if (f.error !== undefined) { err('stage-ledger-chain', `${f.file}: ${f.error}`); return []; }
  const doc = f.doc;
  if (!isObj(doc) || doc.version !== 1 || !Array.isArray(doc.stages)) { err('stage-ledger-chain', `${f.file}: version 1 and a stages list required`); return []; }
  const out: { id: string; liaison: string }[] = [];
  for (const [i, s] of doc.stages.entries()) {
    const id = isObj(s) && typeof s.id === 'string' ? s.id : '';
    const liaison = isObj(s) && typeof s.liaison === 'string' ? s.liaison : '';
    if (!/^[a-z][a-z0-9-]*$/u.test(id) || !liaison) { err('stage-ledger-chain', `${f.file}: stages[${i}] needs id (a slug) and liaison (a liaison-map stage)`); continue; }
    if (out.some(x => x.id === id || x.liaison === liaison)) { err('stage-ledger-chain', `${f.file}: stages[${i}] ${id}/${liaison} twice`); continue; }
    out.push({ id, liaison });
  }
  return out;
}

export function lintStageLedgers(i: StageLedgerLintInput): StageLedgerLintResult {
  const findings: StageLedgerFinding[] = [];
  const err = (code: string, message: string) => { findings.push({ level: 'error', code, message }); };
  const warn = (code: string, message: string) => { findings.push({ level: 'warning', code, message }); };
  const chain = parseChain(i.chain, err);
  for (const c of chain) {
    const facts = i.liaison.get(c.liaison);
    if (!facts) err('stage-ledger-chain', `${i.chain.file}: ${c.id} → ${c.liaison} is not a liaison-map rnr stage`);
    else if (facts.A.length !== 1) err('stage-ledger-owner', `${c.liaison}: liaison-map rnr A must be one actor (got ${facts.A.join(', ') || 'none'})`);
  }
  // stage id → the first YAML that declared it · ledger → its stage
  const byStage = new Map<string, { file: string; owner: string; door: string; ledger: string; paths: string[] }>();
  const byLedger = new Map<string, string>();
  for (const f of i.policies) {
    if (f.error !== undefined) { err('stage-ledger-policy', `${f.file}: ${f.error}`); continue; }
    const doc = f.doc;
    if (!isObj(doc)) { err('stage-ledger-policy', `${f.file}: not a mapping`); continue; }
    const stage = typeof doc.stage === 'string' ? doc.stage : '';
    const c = chain.find(x => x.id === stage);
    if (!c) { err('stage-ledger-unknown-stage', `${f.file}: stage ${JSON.stringify(doc.stage ?? null)} is not in ${i.chain.file}`); continue; }
    const singleDoor = typeof doc.door === 'string' && doc.door.trim() !== '';
    if (!singleDoor) err('stage-ledger-door', `${f.file}: door must be one seat/door address (got ${JSON.stringify(doc.door ?? null)}) — one stage · one door`);
    const parsed = parseStagePolicy(doc, f.file.replace(/\.ya?ml$/u, ''));
    for (const e of parsed.errors) if (!(singleDoor === false && e.startsWith('door:'))) err('stage-ledger-policy', `${f.file}: ${e}`);
    const ledger = typeof doc.ledger === 'string' && doc.ledger.trim() ? doc.ledger.trim() : stageLedgerRel(stage);
    const prev = byStage.get(stage);
    if (prev) { err('stage-ledger-duplicate', `${f.file}: stage ${stage} is also declared by ${prev.file} — one stage · one ledger`); continue; }
    const ledgerOf = byLedger.get(ledger);
    if (ledgerOf !== undefined) { err('stage-ledger-duplicate', `${f.file}: ledger ${ledger} is also the ${ledgerOf} stage's — one ledger per stage`); continue; }
    byLedger.set(ledger, stage);
    if (typeof doc.liaison_stage === 'string' && doc.liaison_stage !== c.liaison) err('stage-ledger-liaison-stage', `${f.file}: liaison_stage ${doc.liaison_stage} but ${i.chain.file} maps ${stage} → ${c.liaison}`);
    const owner = up(doc.owner);
    const facts = i.liaison.get(c.liaison);
    if (facts && facts.A.length === 1 && owner !== facts.A[0]) err('stage-ledger-owner', `${f.file}: owner ${owner || '(none)'} ≠ liaison-map ${c.liaison} A ${facts.A[0]} — one stage · one owner`);
    if (facts && !facts.ledgers.includes(`stage-ledger/${stage}`)) warn('stage-ledger-rnr-ledger', `${c.liaison}: liaison-map rnr action_rights.ledgers lacks stage-ledger/${stage} (the A's ledger)`);
    const rawPaths = Array.isArray(doc.paths) ? doc.paths : [];
    const paths = rawPaths.filter((p): p is Obj => isObj(p) && typeof p.id === 'string' && isObj(p.match)).map(p => String(p.id));
    byStage.set(stage, { file: f.file, owner, door: singleDoor ? up(doc.door) : '', ledger, paths });
  }
  const rows: StageLedgerRow[] = chain.map(c => {
    const d = byStage.get(c.id);
    const a = i.liaison.get(c.liaison)?.A;
    if (!d) {
      warn('stage-ledger-missing', `${c.liaison}(${c.id}): 원장 미선언 — no graphs/policies/stage-ledger/${c.id}.yaml yet (owner by liaison map: ${a?.join(', ') || '?'})`);
      return { stage: c.id, liaison: c.liaison, owner: a?.length === 1 ? a[0]! : '', declared: false, ledger: null, doors: 0, paths: [], sidePaths: 0 };
    }
    return { stage: c.id, liaison: c.liaison, owner: d.owner, declared: true, ledger: d.ledger, doors: d.door ? 1 : 0, paths: d.paths, sidePaths: Math.max(0, d.paths.length - 1) };
  });
  return { findings, rows };
}

/** One line for the lint footer / the retro table: «단계 원장 1:1:1 3/8 · 배정 DSP stage-ledger/assign.jsonl 문 1 · 옆문 5 · …». */
export function stageLedgerSummary(rows: readonly StageLedgerRow[]): string {
  const declared = rows.filter(r => r.declared);
  const parts = declared.map(r => `${r.liaison} ${r.owner} ${r.ledger} 문 ${r.doors} · 옆문 ${r.sidePaths}`);
  const missing = rows.filter(r => !r.declared).map(r => r.liaison);
  return `단계 원장 1:1:1 ${declared.length}/${rows.length}${parts.length ? ` — ${parts.join(' | ')}` : ''}${missing.length ? ` — 미선언: ${missing.join(' · ')}` : ''}`;
}

const readYaml = (dir: string, file: string): StagePolicyFile => {
  try { return { file, doc: parse(readFileSync(join(dir, file), 'utf8')) as unknown }; }
  catch (e) { return { file, error: e instanceof Error ? e.message.split('\n')[0]! : String(e) }; }
};

/** The loader (fail-closed: an unreadable dir / chain / YAML is an error naming the file). `liaison` comes from the parsed map. */
export function readStageLedgerLintInput(liaison: ReadonlyMap<string, LiaisonStageFacts>, dir: string = stagePolicyDir()): StageLedgerLintInput {
  if (!existsSync(join(dir, STAGE_CHAIN_FILE))) return { chain: { file: STAGE_CHAIN_FILE, error: `${join(dir, STAGE_CHAIN_FILE)} missing` }, policies: [], liaison };
  let files: string[] = [];
  try { files = readdirSync(dir).filter(n => /\.ya?ml$/u.test(n) && n !== STAGE_CHAIN_FILE).sort(); }
  catch (e) { return { chain: { file: dir, error: e instanceof Error ? e.message : String(e) }, policies: [], liaison }; }
  return { chain: readYaml(dir, STAGE_CHAIN_FILE), policies: files.map(n => readYaml(dir, n)), liaison };
}

/** liaison map rnr → the stage facts the lint compares against (kind stage only). */
export function liaisonStageFacts(domains: Iterable<{ readonly id: string; readonly kind: string; readonly A: readonly string[]; readonly actionRights: { readonly ledgers: readonly string[] } }>): Map<string, LiaisonStageFacts> {
  const out = new Map<string, LiaisonStageFacts>();
  for (const d of domains) if (d.kind === 'stage') out.set(d.id, { A: d.A.map(up), ledgers: d.actionRights.ledgers });
  return out;
}
