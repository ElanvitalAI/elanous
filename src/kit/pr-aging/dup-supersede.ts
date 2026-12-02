/**
 * DUP-PR-SAME-CELL-SUPERSEDE (0.4.3 P0 · DSP):
 * Detect open PR pairs working on the exact same cell or goal fingerprint, keep only the newest PR,
 * inject `Supersedes: #N` on PR creation, auto-close older duplicates after confirming same cell/goal,
 * and expose open-PR-by-cell lookup so DSP never assigns a second hand to a cell with an open PR.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { governorHome } from '../gh-governor/index.js';
import type { OpenPrRecord } from '../gh-governor/open-pr-snapshot.js';

export type WorkFingerprintKind = 'cell' | 'goal';

export interface WorkFingerprint {
  readonly kind: WorkFingerprintKind;
  readonly id: string;
  readonly key: string;
}

export interface FingerprintPrInput {
  readonly pr?: number;
  readonly number?: number;
  readonly title?: string;
  readonly body?: string;
  readonly headRef?: string;
  readonly cell?: { readonly id: string; readonly status?: string } | null;
  readonly labels?: readonly string[];
  readonly held?: boolean;
}

export interface DuplicateWorkGroup {
  readonly key: string;
  readonly kind: WorkFingerprintKind;
  readonly id: string;
  readonly winner: number;
  readonly superseded: readonly number[];
  readonly kept: readonly number[];
  readonly all: readonly number[];
}

export interface DuplicateWorkSummary {
  readonly pairs: number;
  readonly groups: readonly DuplicateWorkGroup[];
}

const CELL_ID_TOKEN = /(?<![A-Za-z0-9_-])[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+(?![A-Za-z0-9_-])/gu;
const CELL_REF_LINE = /^[ \t]*(?:[-*][ \t]*)?(?:\*\*)?(?:칸|닫음|cells?|closes?)(?:\*\*)?(?:[ \t]*[:：]|[ \t]+)(.*)$/iu;
const GOAL_REF_LINE = /^[ \t]*(?:[-*][ \t]*)?(?:\*\*)?(?:골|goal|goal_id|mission|mission_id)(?:\*\*)?[ \t]*[:：][ \t]*(.+)$/iu;
const SELF_IMPL_BRANCH = /(?:^|\/)self-impl[/-]([a-z0-9][a-z0-9._-]{2,})/iu;
const NON_CELL_TOKENS = new Set([
  'PR-TRIAGE', 'PREGATE-GREEN', 'PREGATE-RED', 'SIM-WORLD', 'JSON-RPC', 'CI-CD', 'UTF-8', 'SHA-256',
]);

function normalizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 64);
}

function pickCellToken(text: string): string | null {
  for (const tok of text.match(CELL_ID_TOKEN) ?? []) {
    if (tok.length < 5) continue;
    if (NON_CELL_TOKENS.has(tok)) continue;
    if (/^[A-Z]{2,}-[0-9]+$/u.test(tok) && /^(?:HAND|PR|GH|TS|ERR|HTTP|UTC)-/u.test(tok)) continue;
    return tok;
  }
  return null;
}

/**
 * Extract a canonical cell or goal work fingerprint from a PR's resolved cell, body, title, or branch.
 * Returns null when the PR carries neither a cell id nor a goal fingerprint.
 */
export function prWorkFingerprint(
  pr: FingerprintPrInput,
  knownCellIds?: ReadonlySet<string>,
): WorkFingerprint | null {
  if (pr.cell?.id && pr.cell.id.trim()) {
    const id = pr.cell.id.trim().toUpperCase();
    return { kind: 'cell', id, key: `cell:${id}` };
  }

  for (const line of (pr.body ?? '').split(/\r?\n/u)) {
    const m = CELL_REF_LINE.exec(line);
    if (!m) continue;
    const head = m[1]!.split(/[(（]/u)[0]!.replace(/\*\*/gu, ' ');
    for (const tok of head.match(CELL_ID_TOKEN) ?? []) {
      if (knownCellIds && knownCellIds.size > 0) {
        if (knownCellIds.has(tok)) return { kind: 'cell', id: tok, key: `cell:${tok}` };
      } else {
        const picked = pickCellToken(tok);
        if (picked) return { kind: 'cell', id: picked, key: `cell:${picked}` };
      }
    }
  }

  const title = pr.title ?? '';
  if (knownCellIds && knownCellIds.size > 0) {
    for (const tok of title.match(CELL_ID_TOKEN) ?? []) {
      if (knownCellIds.has(tok)) return { kind: 'cell', id: tok, key: `cell:${tok}` };
    }
  } else {
    const paren = /\(([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+)\)/u.exec(title);
    if (paren && pickCellToken(paren[1]!)) {
      const id = paren[1]!;
      return { kind: 'cell', id, key: `cell:${id}` };
    }
    const picked = pickCellToken(title);
    if (picked) return { kind: 'cell', id: picked, key: `cell:${picked}` };
  }

  if (knownCellIds && knownCellIds.size > 0 && pr.headRef) {
    const refLower = pr.headRef.toLowerCase();
    const matches: string[] = [];
    for (const cid of knownCellIds) {
      if (cid.length < 6) continue;
      const esc = cid.toLowerCase().replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
      if (new RegExp(`(?<![a-z0-9])${esc}(?![a-z0-9])`, 'u').test(refLower)) matches.push(cid);
    }
    if (matches.length === 1) {
      const id = matches[0]!;
      return { kind: 'cell', id, key: `cell:${id}` };
    }
  }

  for (const line of (pr.body ?? '').split(/\r?\n/u)) {
    const gm = GOAL_REF_LINE.exec(line);
    if (!gm) continue;
    const slug = normalizeSlug(gm[1]!.split(/[(（·|]/u)[0] ?? '');
    if (slug.length >= 3) return { kind: 'goal', id: slug, key: `goal:${slug}` };
  }

  if (pr.headRef) {
    const sm = SELF_IMPL_BRANCH.exec(pr.headRef);
    if (sm) {
      const slug = normalizeSlug(sm[1]!);
      if (slug.length >= 3) return { kind: 'goal', id: slug, key: `goal:${slug}` };
    }
  }

  return null;
}

function prNoOf(pr: FingerprintPrInput): number | null {
  const n = pr.pr ?? pr.number;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * Group open PRs by identical cell/goal fingerprint. For every group with >= 2 PRs,
 * the highest PR number is the winner and all older non-kept PRs are marked superseded.
 */
export function findDuplicateWorkPrs(
  prs: readonly FingerprintPrInput[],
  opts: { keepLabels?: readonly string[]; knownCellIds?: ReadonlySet<string> } = {},
): DuplicateWorkGroup[] {
  const keepSet = new Set(opts.keepLabels ?? ['elanous:keep']);
  const byKey = new Map<string, { fp: WorkFingerprint; items: Array<{ pr: number; keep: boolean }> }>();
  const seenPr = new Set<number>();

  for (const p of prs) {
    const n = prNoOf(p);
    if (n === null || seenPr.has(n)) continue;
    seenPr.add(n);
    const fp = prWorkFingerprint(p, opts.knownCellIds);
    if (!fp) continue;
    const keep = Boolean(p.held) || (p.labels ?? []).some(l => keepSet.has(l));
    const entry = byKey.get(fp.key) ?? { fp, items: [] };
    entry.items.push({ pr: n, keep });
    byKey.set(fp.key, entry);
  }

  const groups: DuplicateWorkGroup[] = [];
  for (const { fp, items } of byKey.values()) {
    if (items.length < 2) continue;
    const sorted = [...items].sort((a, b) => a.pr - b.pr);
    const winner = sorted[sorted.length - 1]!.pr;
    const older = sorted.slice(0, -1);
    const superseded = older.filter(x => !x.keep).map(x => x.pr);
    const kept = older.filter(x => x.keep).map(x => x.pr);
    groups.push({
      key: fp.key,
      kind: fp.kind,
      id: fp.id,
      winner,
      superseded,
      kept,
      all: sorted.map(x => x.pr),
    });
  }
  return groups.sort((a, b) => a.key.localeCompare(b.key));
}

export function countDuplicateWorkPairs(
  prs: readonly FingerprintPrInput[],
  opts: { keepLabels?: readonly string[]; knownCellIds?: ReadonlySet<string> } = {},
): DuplicateWorkSummary {
  const groups = findDuplicateWorkPrs(prs, opts);
  const pairs = groups.reduce((acc, g) => acc + g.superseded.length, 0);
  return { pairs, groups };
}

export interface PrCreatePayload {
  readonly title: string;
  readonly body: string;
  readonly headRef?: string;
}

/** Extract title, body, and head branch from `gh pr create` CLI args without mutating them. */
export function extractPrCreatePayload(args: readonly string[]): PrCreatePayload | null {
  if (args[0] !== 'pr' || args[1] !== 'create') return null;
  if (args.some(a => a === '--help' || a === '-h' || a === '--web' || a === '-w')) return null;
  let title = '';
  let body = '';
  let headRef: string | undefined;
  for (let i = 2; i < args.length; i++) {
    const a = args[i]!;
    if ((a === '--title' || a === '-t') && i + 1 < args.length) { title = args[++i]!; continue; }
    if (a.startsWith('--title=')) { title = a.slice('--title='.length); continue; }
    if ((a === '--head' || a === '-H') && i + 1 < args.length) { headRef = args[++i]!; continue; }
    if (a.startsWith('--head=')) { headRef = a.slice('--head='.length); continue; }
    if ((a === '--body' || a === '-b') && i + 1 < args.length) { body = args[++i]!; continue; }
    if (a.startsWith('--body=')) { body = a.slice('--body='.length); continue; }
    if ((a === '--body-file' || a === '-F') && i + 1 < args.length) {
      const p = args[++i]!;
      if (p !== '-' && existsSync(p)) {
        try { body = readFileSync(p, 'utf8'); } catch { /* fail-open */ }
      }
      continue;
    }
    if (a.startsWith('--body-file=')) {
      const p = a.slice('--body-file='.length);
      if (p !== '-' && existsSync(p)) {
        try { body = readFileSync(p, 'utf8'); } catch { /* fail-open */ }
      }
    }
  }
  return { title, body, ...(headRef ? { headRef } : {}) };
}

export interface PrCreateSupersedeInjection {
  readonly args: string[];
  readonly cleanup: () => void;
  readonly injected: boolean;
  readonly supersedes: readonly number[];
  readonly fingerprint: WorkFingerprint | null;
}

/**
 * Inject `Supersedes: #N` lines into `gh pr create` body/body-file args for any older open PRs
 * matching the exact same cell/goal fingerprint. Never mutates caller files.
 */
export function injectPrCreateSupersedes(
  args: readonly string[],
  olderPrs: readonly number[],
  fingerprint: WorkFingerprint | null,
): PrCreateSupersedeInjection {
  const unique = [...new Set(olderPrs.filter(n => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
  const noop: PrCreateSupersedeInjection = { args: [...args], cleanup: () => {}, injected: false, supersedes: unique, fingerprint };
  if (args[0] !== 'pr' || args[1] !== 'create' || unique.length === 0) return noop;
  if (args.some(a => a === '--help' || a === '-h' || a === '--web' || a === '-w' || a === '--fill' || a === '--fill-first' || a === '--fill-verbose')) {
    return noop;
  }

  const appendLines = (body: string): string | null => {
    const missing = unique.filter(n => !new RegExp(`supersedes:?\\s*#${n}\\b`, 'iu').test(body));
    if (missing.length === 0) return null;
    const block = missing.map(n => `Supersedes: #${n}`).join('\n');
    const trimmed = body.replace(/\s+$/u, '');
    return trimmed.length > 0 ? `${trimmed}\n\n${block}\n` : `${block}\n`;
  };

  const out = [...args];
  for (let i = 2; i < out.length; i++) {
    const a = out[i]!;
    if ((a === '--body-file' || a === '-F') && i + 1 < out.length) {
      const filePath = out[i + 1]!;
      if (filePath === '-' || !existsSync(filePath)) return noop;
      const next = appendLines(readFileSync(filePath, 'utf8'));
      if (!next) return noop;
      const dir = mkdtempSync(join(tmpdir(), 'elanous-pr-supersede-'));
      const tmpFile = join(dir, 'pr-body.md');
      writeFileSync(tmpFile, next, 'utf8');
      out[i + 1] = tmpFile;
      return { args: out, cleanup: () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }, injected: true, supersedes: unique, fingerprint };
    }
    if (a.startsWith('--body-file=')) {
      const filePath = a.slice('--body-file='.length);
      if (filePath === '-' || !existsSync(filePath)) return noop;
      const next = appendLines(readFileSync(filePath, 'utf8'));
      if (!next) return noop;
      const dir = mkdtempSync(join(tmpdir(), 'elanous-pr-supersede-'));
      const tmpFile = join(dir, 'pr-body.md');
      writeFileSync(tmpFile, next, 'utf8');
      out[i] = `--body-file=${tmpFile}`;
      return { args: out, cleanup: () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }, injected: true, supersedes: unique, fingerprint };
    }
    if ((a === '--body' || a === '-b') && i + 1 < out.length) {
      const next = appendLines(out[i + 1]!);
      if (!next) return noop;
      out[i + 1] = next;
      return { args: out, cleanup: () => {}, injected: true, supersedes: unique, fingerprint };
    }
    if (a.startsWith('--body=')) {
      const next = appendLines(a.slice('--body='.length));
      if (!next) return noop;
      out[i] = `--body=${next}`;
      return { args: out, cleanup: () => {}, injected: true, supersedes: unique, fingerprint };
    }
  }
  return noop;
}

/**
 * Inspect `gh pr create` args against currently open PRs: if another open PR shares the exact same
 * cell/goal fingerprint (and is not keep-labeled), inject `Supersedes: #N` and return the older PRs to auto-close.
 */
export function planPrCreateSupersede(
  args: readonly string[],
  openPrs: readonly FingerprintPrInput[],
  opts: { keepLabels?: readonly string[]; knownCellIds?: ReadonlySet<string> } = {},
): PrCreateSupersedeInjection {
  const payload = extractPrCreatePayload(args);
  if (!payload) return { args: [...args], cleanup: () => {}, injected: false, supersedes: [], fingerprint: null };
  const fp = prWorkFingerprint(payload, opts.knownCellIds);
  if (!fp) return { args: [...args], cleanup: () => {}, injected: false, supersedes: [], fingerprint: null };
  const keepSet = new Set(opts.keepLabels ?? ['elanous:keep']);
  const older: number[] = [];
  for (const p of openPrs) {
    const n = prNoOf(p);
    if (n === null) continue;
    if (p.held || (p.labels ?? []).some(l => keepSet.has(l))) continue;
    if (payload.headRef && p.headRef && payload.headRef === p.headRef) continue;
    const otherFp = prWorkFingerprint(p, opts.knownCellIds);
    if (otherFp && otherFp.key === fp.key) older.push(n);
  }
  return injectPrCreateSupersedes(args, older, fp);
}

/** Parse the created PR number from `gh pr create` stdout (`https://github.com/owner/repo/pull/12345`). */
export function parseCreatedPrNumber(stdout: string): number | null {
  const m = /\/pull\/([1-9]\d*)\b/u.exec(stdout);
  return m ? Number(m[1]) : null;
}

/** Standard close comment when an older duplicate PR is auto-superseded by a newer PR for the same cell/goal. */
export function buildSupersedeCloseComment(newPrNumber: number, fp: WorkFingerprint): string {
  return `[dup-pr-same-cell-supersede] Superseded by #${newPrNumber} (same ${fp.kind}: ${fp.id}). Reopen if unique work remains.`;
}

/**
 * Auto-close confirmed older open PRs that share the same cell/goal fingerprint as the newly created PR.
 * Only closes PRs strictly older (`old < newPrNumber`) and returns per-PR outcomes (fail-open).
 */
export function closeSupersededOlderPrs(
  newPrNumber: number,
  fp: WorkFingerprint,
  olderPrNumbers: readonly number[],
  closePr: (pr: number, comment: string) => { ok: boolean; why?: string },
): Array<{ pr: number; ok: boolean; why?: string }> {
  const comment = buildSupersedeCloseComment(newPrNumber, fp);
  const out: Array<{ pr: number; ok: boolean; why?: string }> = [];
  for (const oldPr of olderPrNumbers) {
    if (!Number.isInteger(oldPr) || oldPr <= 0 || oldPr >= newPrNumber) continue;
    try {
      const r = closePr(oldPr, comment);
      out.push({ pr: oldPr, ok: r.ok, ...(r.why ? { why: r.why } : {}) });
    } catch (e) {
      out.push({ pr: oldPr, ok: false, why: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

/**
 * Read cached open PR records from `<stateRoot>/gh-governor/open-prs-*.json` (zero network, fail-open).
 */
export function readCachedOpenPrs(stateRoot: string): OpenPrRecord[] {
  try {
    const dir = governorHome(stateRoot);
    if (!existsSync(dir)) return [];
    const files = readdirSync(dir)
      .filter(f => f.startsWith('open-prs-') && f.endsWith('.json'))
      .map(f => join(dir, f));
    let best: { fetchedAt: number; prs: OpenPrRecord[] } | null = null;
    for (const file of files) {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as { v?: number; fetchedAt?: number; prs?: OpenPrRecord[] };
        if (parsed?.v === 1 && typeof parsed.fetchedAt === 'number' && Array.isArray(parsed.prs)) {
          if (!best || parsed.fetchedAt > best.fetchedAt) best = { fetchedAt: parsed.fetchedAt, prs: parsed.prs };
        }
      } catch { /* ignore malformed snapshot */ }
    }
    return best ? best.prs.filter(p => !p.state || p.state === 'OPEN') : [];
  } catch {
    return [];
  }
}

/**
 * Map cell IDs to currently open PR numbers (used by DSP to forbid assigning a second hand onto a cell with an open PR).
 */
export function openPrsByCell(
  openPrs: readonly FingerprintPrInput[],
  knownCellIds?: ReadonlySet<string>,
): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const p of openPrs) {
    const n = prNoOf(p);
    if (n === null) continue;
    const fp = prWorkFingerprint(p, knownCellIds);
    if (!fp || fp.kind !== 'cell') continue;
    const list = out.get(fp.id) ?? [];
    if (!list.includes(n)) list.push(n);
    out.set(fp.id, list);
  }
  return out;
}
