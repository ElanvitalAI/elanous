// DESKTOP-CROSS-PROJECT-MEMORY (DESKTOP-APP §9.3 · 0.4.5 P0):
// Read-only ingestion of external CLI session JSONLs (Codex ~/.codex/sessions/**/*.jsonl & Claude ~/.claude/projects/*/*.jsonl,
// including Windows + WSL path bridging) into per-project memory summaries, plus cross-project proposal cards when a decision,
// failure, or artifact from Project A matches Project B's active context (carrying an explicit provenance link back to Project A).
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

export type ExternalCliSource = 'codex' | 'claude';
export type ProjectMemoryCategory = 'decision' | 'failure' | 'artifact';

export interface ProjectMemoryHighlight {
  readonly category: ProjectMemoryCategory;
  readonly text: string;
  readonly tokens: readonly string[];
}

export interface ProjectMemoryEntry {
  readonly id: string;
  readonly source: ExternalCliSource;
  readonly projectKey: string;
  readonly projectName: string;
  readonly projectPath: string;
  readonly sessionId: string;
  readonly sessionFile: string;
  readonly evidenceLink: string;
  readonly updatedAt: string;
  readonly turnCount: number;
  readonly summary: string;
  readonly highlights: readonly ProjectMemoryHighlight[];
  readonly tokens: readonly string[];
}

export interface ExternalCliDiscoveryOpts {
  /** Codex session roots (default: [CODEX_HOME/sessions or ~/.codex/sessions]). May include both Windows and WSL roots. */
  readonly codexRoots?: readonly string[];
  /** Claude project roots (default: [~/.claude/projects]). May include both Windows and WSL roots. */
  readonly claudeRoots?: readonly string[];
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  readonly home?: string;
}

export interface DiscoveredSessionFile {
  readonly source: ExternalCliSource;
  readonly filePath: string;
  readonly projectHint?: string;
  readonly mtimeIso: string;
}

export interface ExternalCliIngestResult {
  readonly discovered: number;
  readonly ingested: number;
  readonly updated: number;
  readonly skippedMalformedLines: number;
  readonly skippedUnreadableFiles: readonly string[];
  readonly entries: readonly ProjectMemoryEntry[];
  readonly storePath: string;
}

export interface CrossProjectProposalCard {
  readonly id: string;
  readonly targetProject: { readonly key: string; readonly name: string; readonly path: string };
  readonly sourceProject: { readonly key: string; readonly name: string; readonly path: string };
  readonly category: ProjectMemoryCategory;
  readonly title: string;
  readonly proposal: string;
  readonly matchedTerms: readonly string[];
  readonly score: number;
  readonly evidence: {
    readonly source: ExternalCliSource;
    readonly projectName: string;
    readonly sessionId: string;
    readonly sessionFile: string;
    readonly link: string;
    readonly excerpt: string;
  };
  readonly createdAt: string;
}

export interface CrossProjectProposalInput {
  readonly stateRoot: string;
  readonly targetProjectPath: string;
  readonly targetProjectName?: string;
  readonly contextText: string;
  readonly now?: Date;
  readonly limit?: number;
  readonly persist?: boolean;
}

const flat = (s: string): string => s.replace(/\s+/gu, ' ').trim();
const clip = (s: string, maxLen: number): string => (s.length <= maxLen ? s : `${s.slice(0, maxLen - 1)}…`);
const sha16 = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 16);

/**
 * Normalize POSIX, Windows (`C:\...`), and WSL (`/mnt/c/...`) project folder paths onto one canonical key
 * so Project A sessions from Windows Codex and WSL Claude collapse to the exact same project identity.
 */
export function normalizeProjectPath(rawPath: string): { path: string; key: string; name: string } {
  const trimmed = rawPath.trim();
  if (!trimmed) return { path: '', key: 'unknown', name: 'unknown' };

  // Map Windows drive path `C:\foo\bar` -> `/mnt/c/foo/bar` for cross-environment parity
  const winMatch = /^([A-Za-z]):[\\/](.*)$/u.exec(trimmed);
  let normalized = trimmed;
  if (winMatch) {
    const drive = winMatch[1]!.toLowerCase();
    const rest = winMatch[2]!.replace(/\\/gu, '/').replace(/\/+$/u, '');
    normalized = `/mnt/${drive}/${rest}`;
  } else {
    normalized = trimmed.replace(/\\/gu, '/').replace(/\/+$/u, '') || '/';
  }

  const key = normalized.toLowerCase();
  const segs = normalized.split('/').filter(Boolean);
  const name = segs.at(-1) ?? 'root';
  return { path: normalized, key, name };
}

/** Decode a Claude project directory slug like `-mnt-c-work-proj-a` when JSONL lacks an explicit `cwd`. */
function projectPathFromClaudeSlug(slug: string): string {
  const trimmed = slug.trim();
  if (!trimmed) return 'unknown';
  if (trimmed.startsWith('-')) return `/${trimmed.slice(1).replace(/-/gu, '/')}`;
  return trimmed;
}

const stopWords = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'will', 'into', 'your', 'about', 'then', 'when',
  '있는', '하는', '에서', '으로', '그리고', '하지만', '대한', '통해', '위해', '관련', '확인', '진행', '작업', '프로젝트',
]);

/** Extract normalized bilingual (Korean + English/identifier) tokens for deterministic cross-project matching. Pure. */
export function extractContextTokens(text: string): string[] {
  const cleaned = text.toLowerCase();
  const matches = cleaned.match(/[a-z0-9][a-z0-9._-]{1,}|[가-힣]{2,}/gu) ?? [];
  const out = new Set<string>();
  for (const tok of matches) {
    const t = tok.replace(/^[._-]+|[._-]+$/gu, '');
    if (t.length < 2 || /^\d+$/u.test(t) || stopWords.has(t)) continue;
    out.add(t);
  }
  return [...out].sort();
}

/** Default Codex session roots (`CODEX_HOME/sessions`, `~/.codex/sessions`). */
export function defaultCodexSessionRoots(env: Readonly<NodeJS.ProcessEnv> = process.env, home = homedir()): string[] {
  const roots = new Set<string>();
  const codexHome = env.CODEX_HOME?.trim();
  if (codexHome) roots.add(join(codexHome, 'sessions'));
  roots.add(join(home, '.codex', 'sessions'));
  return [...roots];
}

/** Default Claude project roots (`~/.claude/projects`). */
export function defaultClaudeProjectRoots(home = homedir()): string[] {
  return [join(home, '.claude', 'projects')];
}

function walkJsonlFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkJsonlFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      out.push(full);
    }
  }
  return out;
}

/** Read-only discovery of Codex (`*.jsonl`) and Claude (`<project>/*.jsonl`) session transcripts. Never mutates source files. */
export function discoverExternalCliSessions(opts: ExternalCliDiscoveryOpts = {}): DiscoveredSessionFile[] {
  const env = opts.env ?? process.env;
  const home = opts.home ?? env.HOME ?? homedir();
  const codexRoots = opts.codexRoots ?? defaultCodexSessionRoots(env, home);
  const claudeRoots = opts.claudeRoots ?? defaultClaudeProjectRoots(home);

  const seen = new Set<string>();
  const files: DiscoveredSessionFile[] = [];

  for (const root of codexRoots) {
    for (const filePath of walkJsonlFiles(root)) {
      const abs = resolve(filePath);
      if (seen.has(abs)) continue;
      seen.add(abs);
      let mtimeIso = new Date().toISOString();
      try { mtimeIso = statSync(abs).mtime.toISOString(); } catch { /* keep default */ }
      files.push({ source: 'codex', filePath: abs, mtimeIso });
    }
  }

  for (const root of claudeRoots) {
    if (!existsSync(root)) continue;
    let projectDirs;
    try { projectDirs = readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const dirEntry of projectDirs) {
      if (!dirEntry.isDirectory()) continue;
      const projDir = join(root, dirEntry.name);
      for (const filePath of walkJsonlFiles(projDir)) {
        const abs = resolve(filePath);
        if (seen.has(abs)) continue;
        seen.add(abs);
        let mtimeIso = new Date().toISOString();
        try { mtimeIso = statSync(abs).mtime.toISOString(); } catch { /* keep default */ }
        files.push({ source: 'claude', filePath: abs, projectHint: dirEntry.name, mtimeIso });
      }
    }
  }

  return files.sort((a, b) => a.filePath.localeCompare(b.filePath));
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block === 'string') { parts.push(block); continue; }
    if (!block || typeof block !== 'object') continue;
    const rec = block as Record<string, unknown>;
    if (typeof rec.text === 'string') parts.push(rec.text);
    else if (typeof rec.content === 'string') parts.push(rec.content);
  }
  return parts.join('\n');
}

function classifyHighlightCategory(text: string): ProjectMemoryCategory | null {
  const lower = text.toLowerCase();
  if (/(?:실패|오류|버그|충돌|막힘|금지|주의|피해야|fail(?:ed|ure)?|error|bug|pitfall|avoid|broken|regression)/iu.test(lower)) {
    return 'failure';
  }
  if (/(?:결정|확정|합의|채택|원칙|정책|표준|decided|decision|agreed|adopted|standardize|policy)/iu.test(lower)) {
    return 'decision';
  }
  if (/(?:산출물|생성|구현|배포|템플릿|스크립트|모듈|문서|artifact|created|implemented|generated|template|script|deliverable|schema)/iu.test(lower)) {
    return 'artifact';
  }
  return null;
}

export interface ParsedExternalSession {
  readonly entry: ProjectMemoryEntry | null;
  readonly malformedLines: number;
}

/** Parse one external CLI session JSONL file strictly read-only into a normalized ProjectMemoryEntry. */
export function parseExternalCliSessionFile(file: DiscoveredSessionFile): ParsedExternalSession {
  const raw = readFileSync(file.filePath, 'utf8');
  const lines = raw.split('\n').filter((l) => l.trim().length > 0);
  let malformedLines = 0;
  let cwd = '';
  let sessionId = basename(file.filePath, '.jsonl');
  let latestTimestamp = file.mtimeIso;
  const userTexts: string[] = [];
  const assistantTexts: string[] = [];
  const highlights: ProjectMemoryHighlight[] = [];
  const seenHighlightText = new Set<string>();

  const pushHighlight = (text: string, explicitCategory?: ProjectMemoryCategory) => {
    const cleaned = flat(text);
    if (cleaned.length < 8) return;
    const category = explicitCategory ?? classifyHighlightCategory(cleaned);
    if (!category) return;
    const clipped = clip(cleaned, 240);
    const dedupeKey = `${category}:${clipped.toLowerCase()}`;
    if (seenHighlightText.has(dedupeKey)) return;
    seenHighlightText.add(dedupeKey);
    highlights.push({ category, text: clipped, tokens: extractContextTokens(clipped) });
  };

  for (const line of lines) {
    let rec: Record<string, unknown>;
    try { rec = JSON.parse(line) as Record<string, unknown>; }
    catch { malformedLines += 1; continue; }
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) { malformedLines += 1; continue; }

    const ts = typeof rec.timestamp === 'string' ? rec.timestamp : (typeof rec.at === 'string' ? rec.at : null);
    if (ts && Number.isFinite(Date.parse(ts))) latestTimestamp = ts;

    // Explicit cwd / sessionId fields (Claude Code or generic)
    if (typeof rec.cwd === 'string' && rec.cwd.trim()) cwd = rec.cwd.trim();
    if (typeof rec.sessionId === 'string' && rec.sessionId.trim()) sessionId = rec.sessionId.trim();
    if (typeof rec.session_id === 'string' && rec.session_id.trim()) sessionId = rec.session_id.trim();

    // Codex `session_meta` payload
    const payload = rec.payload && typeof rec.payload === 'object' && !Array.isArray(rec.payload)
      ? rec.payload as Record<string, unknown>
      : null;
    if (rec.type === 'session_meta' && payload) {
      if (typeof payload.cwd === 'string' && payload.cwd.trim()) cwd = payload.cwd.trim();
      if (typeof payload.id === 'string' && payload.id.trim()) sessionId = payload.id.trim();
      continue;
    }

    // Structured highlight events if emitted directly
    const explicitCat = rec.category === 'decision' || rec.category === 'failure' || rec.category === 'artifact'
      ? rec.category
      : (payload && (payload.category === 'decision' || payload.category === 'failure' || payload.category === 'artifact')
        ? payload.category
        : undefined);

    // Codex `response_item` / `event_msg`
    if (payload) {
      const role = typeof payload.role === 'string' ? payload.role.toLowerCase() : '';
      const text = extractTextFromContent(payload.content ?? payload.message ?? payload.text);
      if (text.trim()) {
        if (role === 'user') userTexts.push(flat(text));
        else if (role === 'assistant' || payload.type === 'agent_message') assistantTexts.push(flat(text));
        pushHighlight(text, explicitCat);
      }
      continue;
    }

    // Claude Code `type: 'user' | 'assistant'` with `message.content`
    const msg = rec.message && typeof rec.message === 'object' && !Array.isArray(rec.message)
      ? rec.message as Record<string, unknown>
      : null;
    const role = typeof rec.type === 'string' ? rec.type.toLowerCase() : (typeof msg?.role === 'string' ? msg.role.toLowerCase() : '');
    const text = extractTextFromContent(msg?.content ?? rec.content ?? rec.text);
    if (text.trim()) {
      if (role === 'user') userTexts.push(flat(text));
      else if (role === 'assistant') assistantTexts.push(flat(text));
      pushHighlight(text, explicitCat);
    }
  }

  const turnCount = userTexts.length + assistantTexts.length;
  if (turnCount === 0 && highlights.length === 0) {
    return { entry: null, malformedLines };
  }

  const rawProjectPath = cwd || (file.projectHint ? projectPathFromClaudeSlug(file.projectHint) : dirname(file.filePath));
  const project = normalizeProjectPath(rawProjectPath);
  const summaryParts: string[] = [];
  if (userTexts[0]) summaryParts.push(`요청: ${clip(userTexts[0], 140)}`);
  if (assistantTexts.at(-1)) summaryParts.push(`결과: ${clip(assistantTexts.at(-1)!, 180)}`);
  if (!summaryParts.length && highlights[0]) summaryParts.push(highlights[0].text);
  const summary = summaryParts.join(' · ');

  // Fallback highlight so even a concise session contributes an artifact/decision summary if matched
  if (highlights.length === 0 && summary) {
    highlights.push({ category: 'artifact', text: clip(summary, 240), tokens: extractContextTokens(summary) });
  }

  const allTokens = new Set<string>();
  for (const t of extractContextTokens(`${project.name} ${summary}`)) allTokens.add(t);
  for (const h of highlights) for (const t of h.tokens) allTokens.add(t);

  const id = sha16(`${file.source}|${project.key}|${sessionId}`);
  const evidenceLink = `session://${file.source}/${encodeURIComponent(project.name)}/${encodeURIComponent(sessionId)}?file=${encodeURIComponent(file.filePath)}`;

  return {
    entry: {
      id,
      source: file.source,
      projectKey: project.key,
      projectName: project.name,
      projectPath: project.path,
      sessionId,
      sessionFile: file.filePath,
      evidenceLink,
      updatedAt: latestTimestamp,
      turnCount,
      summary,
      highlights,
      tokens: [...allTokens].sort(),
    },
    malformedLines,
  };
}

export function crossProjectMemoryDir(stateRoot: string): string {
  return join(resolve(stateRoot), 'cross-project-memory');
}

export function projectMemoriesStorePath(stateRoot: string): string {
  return join(crossProjectMemoryDir(stateRoot), 'memories.json');
}

export function crossProjectProposalsPath(stateRoot: string): string {
  return join(crossProjectMemoryDir(stateRoot), 'proposals.jsonl');
}

interface StoredMemoriesFile {
  readonly version: number;
  readonly updatedAt: string;
  readonly entries: readonly ProjectMemoryEntry[];
}

export function loadProjectMemories(stateRoot: string): ProjectMemoryEntry[] {
  const path = projectMemoriesStorePath(stateRoot);
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as StoredMemoriesFile;
    return Array.isArray(parsed.entries) ? [...parsed.entries] : [];
  } catch {
    return [];
  }
}

function saveProjectMemories(stateRoot: string, entries: readonly ProjectMemoryEntry[], now: Date): string {
  const path = projectMemoriesStorePath(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  const payload: StoredMemoriesFile = {
    version: 1,
    updatedAt: now.toISOString(),
    entries: [...entries].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id)),
  };
  const tmp = `${path}.tmp.${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
  return path;
}

/**
 * Discover and ingest external CLI sessions (Codex & Claude) strictly read-only into `<stateRoot>/cross-project-memory/memories.json`.
 * Idempotent upsert by deterministic `(source, projectKey, sessionId)` id.
 */
export function ingestExternalCliSessions(
  stateRoot: string,
  opts: ExternalCliDiscoveryOpts & { readonly now?: Date } = {},
): ExternalCliIngestResult {
  const now = opts.now ?? new Date();
  const discoveredFiles = discoverExternalCliSessions(opts);
  const existing = new Map(loadProjectMemories(stateRoot).map((e) => [e.id, e]));
  let ingested = 0;
  let updated = 0;
  let skippedMalformedLines = 0;
  const skippedUnreadableFiles: string[] = [];

  for (const file of discoveredFiles) {
    let parsed: ParsedExternalSession;
    try {
      parsed = parseExternalCliSessionFile(file);
    } catch {
      skippedUnreadableFiles.push(file.filePath);
      continue;
    }
    skippedMalformedLines += parsed.malformedLines;
    if (!parsed.entry) continue;
    if (existing.has(parsed.entry.id)) updated += 1;
    else ingested += 1;
    existing.set(parsed.entry.id, parsed.entry);
  }

  const allEntries = [...existing.values()];
  const storePath = saveProjectMemories(stateRoot, allEntries, now);
  return {
    discovered: discoveredFiles.length,
    ingested,
    updated,
    skippedMalformedLines,
    skippedUnreadableFiles,
    entries: allEntries,
    storePath,
  };
}

export function listCrossProjectProposals(stateRoot: string, targetProjectPath?: string): CrossProjectProposalCard[] {
  const path = crossProjectProposalsPath(stateRoot);
  if (!existsSync(path)) return [];
  const targetKey = targetProjectPath ? normalizeProjectPath(targetProjectPath).key : null;
  const cards: CrossProjectProposalCard[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const card = JSON.parse(line) as CrossProjectProposalCard;
      if (targetKey && card.targetProject?.key !== targetKey) continue;
      cards.push(card);
    } catch { /* skip corrupt line */ }
  }
  return cards;
}

const categoryWeight = (cat: ProjectMemoryCategory): number => (cat === 'failure' ? 3 : cat === 'decision' ? 2 : 1);
const categoryLabel = (cat: ProjectMemoryCategory): string => (cat === 'failure' ? '실패 교훈' : cat === 'decision' ? '선행 결정' : '재사용 산출물');

/**
 * Match stored memories from OTHER projects (Project A != Project B) against Project B's active context
 * and produce typed cross-project proposal cards with explicit provenance links back to Project A's session.
 */
export function generateCrossProjectProposals(input: CrossProjectProposalInput): CrossProjectProposalCard[] {
  const now = input.now ?? new Date();
  const limit = input.limit ?? 5;
  if (!Number.isInteger(limit) || limit <= 0) throw new Error('limit must be a positive integer');
  const targetNorm = normalizeProjectPath(input.targetProjectPath);
  const targetProject = {
    key: targetNorm.key,
    name: input.targetProjectName?.trim() || targetNorm.name,
    path: targetNorm.path,
  };
  const contextTokens = new Set(extractContextTokens(input.contextText));
  if (contextTokens.size === 0) return [];

  const memories = loadProjectMemories(input.stateRoot);
  const candidates: CrossProjectProposalCard[] = [];

  for (const mem of memories) {
    // Strictly cross-project: never self-propose Project B's own memories back to Project B
    if (mem.projectKey === targetProject.key) continue;

    let bestHighlight: ProjectMemoryHighlight | null = null;
    let bestOverlap: string[] = [];
    let bestScore = 0;

    for (const h of mem.highlights) {
      const overlap = h.tokens.filter((t) => contextTokens.has(t));
      if (overlap.length === 0) continue;
      const score = overlap.length * 10 + categoryWeight(h.category);
      if (score > bestScore) {
        bestScore = score;
        bestHighlight = h;
        bestOverlap = overlap;
      }
    }

    if (!bestHighlight || bestOverlap.length === 0) continue;

    const cardId = `cp-${sha16(`${targetProject.key}|${mem.projectKey}|${mem.sessionId}|${bestHighlight.category}`)}`;
    const label = categoryLabel(bestHighlight.category);
    candidates.push({
      id: cardId,
      targetProject,
      sourceProject: { key: mem.projectKey, name: mem.projectName, path: mem.projectPath },
      category: bestHighlight.category,
      title: `[${mem.projectName} → ${targetProject.name}] ${label} 제안`,
      proposal: `${mem.projectName} 프로젝트(${mem.source})의 ${label}을 ${targetProject.name} 맥락(${bestOverlap.slice(0, 5).join(', ')})에 적용 검토: ${clip(bestHighlight.text, 180)}`,
      matchedTerms: bestOverlap,
      score: bestScore,
      evidence: {
        source: mem.source,
        projectName: mem.projectName,
        sessionId: mem.sessionId,
        sessionFile: mem.sessionFile,
        link: mem.evidenceLink,
        excerpt: bestHighlight.text,
      },
      createdAt: now.toISOString(),
    });
  }

  candidates.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const selected = candidates.slice(0, limit);

  if (input.persist !== false && selected.length > 0) {
    const ledgerPath = crossProjectProposalsPath(input.stateRoot);
    mkdirSync(dirname(ledgerPath), { recursive: true });
    const existingIds = new Set(listCrossProjectProposals(input.stateRoot).map((c) => c.id));
    for (const card of selected) {
      if (existingIds.has(card.id)) continue;
      appendFileSync(ledgerPath, `${JSON.stringify(card)}\n`);
      existingIds.add(card.id);
    }
  }

  return selected;
}
