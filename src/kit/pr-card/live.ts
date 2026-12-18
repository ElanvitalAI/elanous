import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parse } from 'yaml';
import { effectiveInstanceRoot, prodInstanceRoot } from '../../instance/resolve.js';
import { logDiagnostic } from '../../mss/logging/diagnostic-sink.js';
import { receiptLedgerPath } from '../receipt/ledger-policy.js';
import { foldCard, type CardPolicy, type CardRow, type Part } from './index.js';

type Raw = Record<string, unknown>;
type Pointer = { file: string; line?: number; ref?: string };
type Sources = Record<'green' | 'red' | 'receipt' | 'review' | 'land' | 'train', string>;
const policyFile = new URL('../../../graphs/policies/pr-card.yaml', import.meta.url);
const object = (v: unknown): Raw | undefined => v && typeof v === 'object' && !Array.isArray(v) ? v as Raw : undefined;
const string = (v: unknown) => typeof v === 'string' ? v : undefined;
const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
const sha = (v: unknown) => typeof v === 'string' && /^[a-f\d]{7,40}$/iu.test(v) ? v.toLowerCase() : undefined;
const list = (v: unknown) => Array.isArray(v) ? v : [];
const strings = (v: unknown) => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined;
const includes = (v: unknown, pr: number) => list(v).includes(pr);

function optional<T>(read: () => T, fallback: T): T {
  try { return read(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return fallback;
    throw error;
  }
}

function json(file: string): Raw | undefined {
  return optional(() => object(JSON.parse(readFileSync(file, 'utf8'))), undefined);
}

function inside(file: string, root: string): boolean {
  const rel = relative(realpathSync(root), file);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

function timestamp(v: unknown): string | undefined {
  const ms = typeof v === 'number' ? v * 1000 : Date.parse(string(v) ?? '');
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

const parts: readonly Part[] = ['goal', 'receipt', 'review', 'train', 'proof'];
export function readPrCard(pr: number, options: { root?: string; expand?: true | Part } = {}) {
  const root = resolve(options.root ?? effectiveInstanceRoot());
  const policy = parse(readFileSync(policyFile, 'utf8')) as CardPolicy & { sources: Sources; live_seat_root: string; metadata_chars: number };
  const bounded = (v: unknown) => string(v)?.slice(0, policy.metadata_chars);
  const live = root === prodInstanceRoot();
  const seat = live ? resolve(process.env.ELANOUS_SEAT_STATE || join(homedir(), policy.live_seat_root)) : root;
  const green = live && process.env.ELANOUS_PREGATE_GREEN_DIR ? resolve(process.env.ELANOUS_PREGATE_GREEN_DIR) : join(seat, policy.sources.green);
  const rows: CardRow[] = [];
  const pointers = new Map<string, Pointer>();
  const add = (row: Omit<CardRow, 'row'>, pointer: Pointer, id: string) => {
    const key = id.length <= policy.metadata_chars && !pointers.has(id) ? id : `source:${rows.length}`;
    rows.push({ ...row, row: key });
    pointers.set(key, pointer);
  };
  const findRef = (value: unknown) => {
    const ref = string(value);
    if (!ref) return undefined;
    return optional(() => {
      const path = realpathSync(resolve(root, ref));
      return [root, seat, green].some(base => optional(() => inside(path, base), false)) && statSync(path).isFile() ? path : undefined;
    }, undefined);
  };
  const ledger = (file: string, project: (raw: Raw, pointer: Pointer, line: number) => void) => {
    const lines = optional(() => readFileSync(file, 'utf8').split('\n'), []);
    for (const [index, line] of lines.entries()) {
      const raw = optional(() => object(JSON.parse(line)), undefined);
      if (raw) project(raw, { file, line: index + 1 }, index + 1);
    }
  };
  const common = (raw: Raw) => ({
    head: sha(raw.head ?? raw.h ?? raw.headCommit), odi: sha(raw.odi ?? raw.patchId),
    at: timestamp(raw.at ?? raw.t), goal: bounded(raw.goal),
  });
  const receipt = (raw: Raw, s: string) => ({ kind: 'receipt' as const, ...common(raw), s, grade: bounded(raw.grade), base: sha(raw.base) });
  const review = (raw: Raw) => {
    const findings = list(raw.findings).map(object).filter((f): f is Raw => f !== undefined && f.fixed !== true);
    return { kind: 'review' as const, ...common(raw), s: bounded(raw.verdict ?? raw.status ?? raw.s)?.toUpperCase(),
      round: count(raw.round ?? raw.reviewRound ?? object(raw.designTransition)?.round),
      core_open: count(raw.core_open) ?? (Array.isArray(raw.findings) ? findings.filter(f => f.class === 'core' && f.kind !== 'security-only').length : list(raw.mustFix).length),
      sec4_open: count(raw.sec4_open) ?? list(raw.securityFindings).length,
      edge_open: count(raw.edge_open) ?? (Array.isArray(raw.findings) ? findings.filter(f => f.class === 'edge').length : list(raw.shouldFix).length),
      by: bounded(raw.reviewer ?? raw.by ?? raw.model),
    };
  };
  for (const [lane, status] of [[green, 'GREEN'], [join(seat, policy.sources.red), 'RED']] as const) {
    for (const entry of optional(() => readdirSync(lane), []).sort()) {
      if (!entry.startsWith(`${pr}-`)) continue;
      const file = join(lane, entry, policy.sources.receipt);
      const raw = json(file);
      const head = sha(raw?.head ?? entry.split('-')[1]);
      if (!raw || !head || (raw.pr !== undefined && Number(raw.pr) !== pr)) continue;
      const s = bounded(raw.status);
      add({ ...receipt(raw, status === 'GREEN' && (s === 'LIGHT_PASS' || s === 'LIGHT_PASS_NOT_FULL_GATE') ? 'LIGHT_PASS' : s === 'DELTA' ? 'DELTA' : status), head,
        at: timestamp(raw.at ?? raw.timestamp) ?? statSync(file).mtime.toISOString() }, { file }, `pregate:${entry}`);
    }
  }
  const reviewDir = join(root, policy.sources.review);
  for (const entry of optional(() => readdirSync(reviewDir), []).sort()) {
    if (!new RegExp(`^pr-${pr}-[a-f0-9]+\\.json$`, 'u').test(entry)) continue;
    const file = join(reviewDir, entry);
    const raw = json(file);
    if (!raw || raw.reviewed === false || (raw.pr !== undefined && Number(raw.pr) !== pr)) continue;
    const row = review(raw);
    if (row.s !== 'PASS' && row.s !== 'FAIL') continue;
    add({ ...row, head: row.head ?? sha(entry.split('-').at(-1)?.split('.')[0]), at: row.at ?? statSync(file).mtime.toISOString() }, { file }, `review:${entry}`);
  }
  ledger(join(root, policy.sources.land), (raw, pointer, line) => {
    if (raw.pr !== pr || raw.synthetic || raw.mode !== 'live') return;
    if (raw.event === 'receipt.carried' && sha(raw.patch_id) && sha(raw.to_head)) {
      add({ kind: 'head', at: timestamp(raw.at), head: sha(raw.from_head), odi: sha(raw.patch_id) }, pointer, `carried:${line}`);
      add({ kind: 'head', at: timestamp(raw.at), head: sha(raw.to_head), odi: sha(raw.patch_id) }, pointer, `land:${line}`);
      return;
    }
    add({ ...common(raw), kind: raw.event === 'landed' ? 'land' : 'head', s: raw.event === 'landed' ? 'done' : undefined }, pointer, `land:${line}`);
  });
  ledger(receiptLedgerPath(root), (raw, pointer, line) => {
    if (raw.pr !== pr) return;
    const kind = raw.kind ?? raw.k;
    const ref = findRef(raw.ref);
    const blob = ref && ref.endsWith('.json') ? json(ref) : undefined;
    const info = { ...blob, ...raw, odi: raw.odi ?? blob?.odi ?? blob?.patchId, at: raw.at ?? raw.t ?? blob?.at };
    const state = bounded(raw.status ?? raw.state ?? raw.s);
    let row: Omit<CardRow, 'row'>;
    switch (kind) {
      case 'pregate': if (raw.ref && !ref) return; row = receipt(info, state ?? 'NONE'); break;
      case 'review': if (raw.ref && !ref) return; row = review(info); break;
      case 'contract': row = { ...common(info), kind: 'goal', core: strings(raw.core), edges: strings(raw.edges), contract_sha: bounded(raw.contract_sha) }; break;
      case 'proof': row = { ...common(info), kind: 'proof', item: bounded(raw.item), pass: typeof raw.pass === 'boolean' ? raw.pass : undefined }; break;
      case 'train': row = { ...common(info), kind: 'train', s: state, cls: bounded(raw.cls) }; break;
      case 'land': row = { ...common(info), kind: 'land', s: 'done' }; break;
      default: return;
    }
    add(row, { ...pointer, ref }, string(raw.id) ?? `ledger:${line}`);
  });
  rows.sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
  const headRows = rows.filter(row => row.head && row.at).reverse();
  ledger(join(root, policy.sources.train), (raw, pointer, line) => {
    const at = timestamp(raw.at);
    let s: string | undefined;
    if (raw.pr === pr) s = bounded(raw.state ?? raw.status);
    else if (['train.take', 'train.intake'].includes(String(raw.event)) && includes(raw.prs, pr)) s = 'boarded';
    else if (raw.event === 'train.serve-done' && includes(raw.cars, pr)) s = includes(raw.landed, pr) ? 'done' : includes(raw.requeued, pr) ? 'boarded' : 'held';
    else if (raw.event === 'train.serve-crash' && includes(raw.cars, pr)) s = 'held';
    if (!s) return;
    const observed = common(raw);
    const head = observed.head ?? headRows.find(row => at && row.at! <= at)?.head;
    add({ ...observed, kind: 'train', head, s, cls: bounded(raw.cls) }, pointer, `train:${line}`);
  });
  rows.sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
  const card = foldCard(pr, rows, policy, detail => logDiagnostic('pr-card', 'next-truncated', detail));
  if (!options.expand) return card;
  const expanded = Object.fromEntries(parts.filter(part => options.expand === true || options.expand === part).map(part => {
    const ids = part === 'proof' ? rows.filter(row => row.kind === part).map(row => row.row) : [card[part].row];
    return [part, ids.flatMap(id => {
      const pointer = id && pointers.get(id);
      if (!pointer) return [];
      const data = readFileSync(pointer.ref ?? pointer.file, 'utf8');
      const raw = !pointer.ref && pointer.line ? data.split('\n')[pointer.line - 1] : data;
      return [{ row: id, ...pointer, raw }];
    })];
  }));
  return { ...card, expanded };
}
