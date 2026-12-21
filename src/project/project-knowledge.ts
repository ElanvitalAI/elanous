// DESKTOP-PROJECT-KNOWLEDGE (0.4.4 · 대표 12-03 18:0x «데스크톱 앱에서는 프로젝트별로 지침과 파일을 미리 넣어서 RAG 처럼 쓸 수 있게»)
//
// S: a desktop project = a folder with its own chat. The owner wants each project to carry «Project instructions» and
//    «Project knowledge» files (md · txt · pdf · docx · xlsx/csv · code) that every turn in that project draws on.
// C: Elanous already has ONE knowledge index — knowledge.db (`docs` rows with vectors ⊕ `docs_fts` BM25, RRF fusion,
//    `domain` axis). A second index would split memory and break «cross-project memory» later.
// Q: what is the smallest piece that makes a project's files retrievable on every turn, isolated per project, for any
//    brain (claude:/agy:/codex/eln) and with a single subscription?
// A: this module. Instructions + a knowledge manifest live beside the project record (`<config>/projects/<id>/`);
//    knowledge chunks go into the SAME knowledge.db as `kind='project'`, `domain='project:<id>'` (one domain per project =
//    isolation). Vectors are the deterministic local hashed embedding (no model, no key — works with any one
//    subscription) and BM25 is always there; retrieval is synchronous so the daemon's turn builder can call it inline.
//    Numbers come from graphs/policies/project-knowledge.yaml.
//
// 세 얼굴: 관측 = the manifest (status · chunks · bytes per file) shown in the Project panel and `debug.log('project.knowledge')` ·
//          판단 근거 = RRF of BM25 ⊕ cosine, a vector-only hit needs `min_vector_similarity` ·
//          수복과 인계 = a failed/missing file keeps its status and error in the manifest; the next sync (panel open, a turn,
//          «Re-index») retries it — a broken index never breaks a turn (callers fail soft).
import { Database } from 'bun:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../debug/log.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { HASH_DIM, hashEmbed } from '../domains/knowledge-hash-embed.js';
import { RRF_K, chunkReport, cosine, knowledgeDbPath, openKnowledgeDb } from '../domains/knowledge.js';
import { ftsQuery } from '../domains/surface-events.js';
import { ensureProjectRelationTables, markdownClaims, projectRelationPaths, reconcileProjectRelations, sheetClaims, type RelationDirection } from './project-relations.js';
import { ProjectStore } from './project-store.js';

// ── policy ──────────────────────────────────────────────────────────

export interface ProjectKnowledgePolicy {
  readonly chunkChars: number;
  readonly topK: number;
  readonly candidatePool: number;
  readonly minVectorSimilarity: number;
  readonly maxFileBytes: number;
  /** The largest project file the desktop chat serves raw (GET /v1/project-files/raw). */
  readonly maxChatRawBytes: number;
  readonly maxContextChars: number;
  readonly maxInstructionsChars: number;
  readonly maxFilesPerFolder: number;
  readonly resyncIntervalSeconds: number;
  /** PROJECT-CHAT-READ — Korean endings stripped from a query word to also search its stem (longest first). */
  readonly querySuffixes: readonly string[];
  /** Request words that carry no subject — dropped from the keyword query. */
  readonly queryStopWords: readonly string[];
  /** project_read — rows per call, files walked per call. */
  readonly readMaxRows: number;
  readonly readMaxFiles: number;
}

export function projectKnowledgePolicyPath(root = resolve(import.meta.dir, '../..')): string {
  return join(root, 'graphs', 'policies', 'project-knowledge.yaml');
}

export function parseProjectKnowledgePolicy(raw: unknown): ProjectKnowledgePolicy {
  const doc = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  if (doc.version !== 1) throw new Error('project-knowledge policy: version must be 1');
  const body = doc.project_knowledge;
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('project-knowledge policy: missing project_knowledge');
  const p = body as Record<string, unknown>;
  const int = (key: string, min: number): number => {
    const v = p[key];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min) throw new Error(`project-knowledge policy: ${key} must be an integer >= ${min}`);
    return v;
  };
  const words = (key: string): string[] => {
    const v = p[key];
    if (!Array.isArray(v) || v.some((w) => typeof w !== 'string' || !w.trim())) throw new Error(`project-knowledge policy: ${key} must be a list of words`);
    return [...new Set(v.map((w) => (w as string).trim().toLowerCase()))].sort((a, b) => b.length - a.length);
  };
  const sim = p.min_vector_similarity;
  if (typeof sim !== 'number' || !Number.isFinite(sim) || sim < 0 || sim > 1) {
    throw new Error('project-knowledge policy: min_vector_similarity must be in [0, 1]');
  }
  const policy: ProjectKnowledgePolicy = {
    chunkChars: int('chunk_chars', 200),
    topK: int('top_k', 1),
    candidatePool: int('candidate_pool', 1),
    minVectorSimilarity: sim,
    maxFileBytes: int('max_file_bytes', 1),
    maxChatRawBytes: int('max_chat_raw_bytes', 1),
    maxContextChars: int('max_context_chars', 200),
    maxInstructionsChars: int('max_instructions_chars', 1),
    maxFilesPerFolder: int('max_files_per_folder', 1),
    resyncIntervalSeconds: int('resync_interval_seconds', 0),
    querySuffixes: words('query_suffixes'),
    queryStopWords: words('query_stop_words'),
    readMaxRows: int('read_max_rows', 1),
    readMaxFiles: int('read_max_files', 1),
  };
  if (policy.candidatePool < policy.topK) throw new Error('project-knowledge policy: candidate_pool must be >= top_k');
  return policy;
}

export function loadProjectKnowledgePolicy(path = projectKnowledgePolicyPath()): ProjectKnowledgePolicy {
  return parseProjectKnowledgePolicy(parseYaml(readFileSync(path, 'utf8')));
}

// ── manifest ────────────────────────────────────────────────────────

export type KnowledgeStatus = 'pending' | 'indexed' | 'failed' | 'missing' | 'too-large' | 'unsupported';

export interface KnowledgeFileState { readonly mtimeMs: number; readonly size: number; readonly chunks: number; readonly relationsIndexed?: boolean }

export interface KnowledgeEntry {
  readonly id: string;
  /** Display name — the uploaded file name or the folder/file base name. */
  readonly name: string;
  /** Absolute path of the indexed file or folder (uploads live under the project's `files/`). */
  readonly source: string;
  readonly type: 'file' | 'folder';
  readonly origin: 'upload' | 'path';
  readonly addedAt: string;
  status: KnowledgeStatus;
  bytes: number;
  chunks: number;
  files: number;
  error?: string;
  indexedAt?: string;
  fileStates: Record<string, KnowledgeFileState>;
}

interface Manifest { v: 1; entries: KnowledgeEntry[] }

const TEXT_EXTENSIONS = new Set([
  '.md', '.markdown', '.mdx', '.txt', '.text', '.rst', '.csv', '.tsv', '.json', '.jsonl', '.yaml', '.yml', '.toml', '.ini',
  '.html', '.htm', '.xml', '.css', '.scss', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.java', '.kt',
  '.rb', '.php', '.c', '.h', '.cc', '.cpp', '.hpp', '.cs', '.swift', '.sh', '.bash', '.zsh', '.sql', '.r', '.lua', '.dart',
  '.vue', '.svelte', '.tex', '.log',
]);
const BINARY_DOC_EXTENSIONS = new Set(['.pdf', '.docx', '.xlsx', '.xls']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', 'target', '__pycache__', '.venv', 'venv']);

export function isSupportedKnowledgeFile(name: string): boolean {
  const ext = extname(name).toLowerCase();
  return TEXT_EXTENSIONS.has(ext) || BINARY_DOC_EXTENSIONS.has(ext);
}

/** One extracted piece of a file with its citation locator (page · sheet · lines). */
export interface KnowledgeSegment { readonly text: string; readonly locator: string | null; readonly claims?: ReturnType<typeof sheetClaims> }

/** Extract text segments; PDF pages and spreadsheet sheets keep their own locator for citations. */
export async function extractKnowledgeSegments(path: string, displayName?: string): Promise<KnowledgeSegment[]> {
  const ext = extname(path).toLowerCase();
  if (ext === '.pdf') {
    const { PDFParse } = await import('pdf-parse');
    const parser = new PDFParse({ data: new Uint8Array(readFileSync(path)) });
    try {
      const result = await parser.getText();
      return result.pages.map((page) => ({ text: page.text, locator: `p. ${page.num}` }));
    } finally {
      await parser.destroy().catch(() => { /* best-effort cleanup */ });
    }
  }
  if (ext === '.docx') {
    const { default: mammoth } = await import('mammoth');
    const result = await mammoth.extractRawText({ path });
    return [{ text: result.value, locator: null }];
  }
  if (ext === '.xlsx' || ext === '.xls') {
    const XLSX = await import('xlsx');
    const wb = XLSX.read(readFileSync(path));
    return wb.SheetNames.flatMap((name) => {
      const sheet = wb.Sheets[name];
      if (!sheet?.['!ref']) return [];
      const claims = displayName === undefined ? undefined : sheetClaims(displayName, name,
        XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, raw: false, defval: '', blankrows: true }),
        XLSX.utils.decode_range(sheet['!ref']).s.r + 1);
      return [{ text: XLSX.utils.sheet_to_csv(sheet), locator: `sheet ${name}`, claims }];
    });
  }
  return [{ text: readFileSync(path, 'utf8'), locator: null }];
}

/** Chunk one segment; plain text (no page) gets a `lines a–b` locator so code and notes are citable too. */
export function chunkSegment(segment: KnowledgeSegment, chunkChars: number): KnowledgeSegment[] {
  const chunks = chunkReport(segment.text, chunkChars).filter((c) => c.trim().length > 0);
  if (segment.locator !== null) return chunks.map((text) => ({ text, locator: segment.locator }));
  let cursor = 0;
  return chunks.map((text) => {
    const at = segment.text.indexOf(text.slice(0, Math.min(64, text.length)), cursor);
    if (at < 0) return { text, locator: null };
    const startLine = segment.text.slice(0, at).split('\n').length;
    const endLine = startLine + text.split('\n').length - 1;
    cursor = at + 1;
    return { text, locator: startLine === endLine ? `line ${startLine}` : `lines ${startLine}–${endLine}` };
  });
}

// ── retrieval types ─────────────────────────────────────────────────

export interface KnowledgeHit {
  /** 1-based citation number in the rendered block. */
  readonly n: number;
  readonly projectId: string;
  readonly entryId: string;
  /** Display name of the file (folder entries: path relative to the folder). */
  readonly name: string;
  readonly path: string;
  readonly locator: string | null;
  readonly text: string;
  readonly matchedBy: 'keyword' | 'vector' | 'both';
  readonly score: number;
}

export interface ProjectTurnKnowledge {
  readonly block: string;
  readonly hits: readonly KnowledgeHit[];
}

export interface SyncResult { readonly indexed: number; readonly removed: number; readonly unchanged: number; readonly failed: number }

const EMBED_MODEL = `hash-ngram-${HASH_DIM}`;
const PROJECT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ENTRY_ID = /^[0-9a-f]{12}$/;

export const projectKnowledgeDomain = (projectId: string): string => `project:${projectId}`;

function escapeLike(s: string): string { return s.replace(/[\\%_]/g, (m) => `\\${m}`); }

/** The citation label shown to the model and the UI: `name · locator`. */
export function citationLabel(hit: Pick<KnowledgeHit, 'name' | 'locator'>): string {
  return hit.locator ? `${hit.name} · ${hit.locator}` : hit.name;
}

/** A safe display/storage name for an uploaded file: base name only, no control characters. */
export function safeUploadName(raw: string): string | null {
  const base = raw.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 160);
  if (!cleaned || cleaned === '.' || cleaned === '..') return null;
  return cleaned;
}

// ── the store ───────────────────────────────────────────────────────

export interface ProjectKnowledgeOptions {
  readonly configRoot?: string;
  readonly dbPath?: string;
  readonly policy?: ProjectKnowledgePolicy;
  readonly now?: () => Date;
}

export class ProjectKnowledge {
  readonly configRoot: string;
  readonly policy: ProjectKnowledgePolicy;
  private readonly dbPath: string;
  private db: Database | null = null;
  private readonly now: () => Date;
  private readonly projects: ProjectStore;
  private readonly running = new Map<string, Promise<SyncResult>>();
  private readonly lastSync = new Map<string, number>();

  constructor(opts: ProjectKnowledgeOptions = {}) {
    this.configRoot = opts.configRoot ?? getElanousConfigDir();
    this.policy = opts.policy ?? loadProjectKnowledgePolicy();
    this.dbPath = opts.dbPath ?? knowledgeDbPath();
    this.now = opts.now ?? (() => new Date());
    this.projects = new ProjectStore(this.configRoot);
  }

  close(): void { this.db?.close(); this.db = null; }

  private database(): Database {
    if (!this.db) {
      const db = openKnowledgeDb(this.dbPath);
      ensureProjectRelationTables(db);
      this.db = db;
    }
    return this.db;
  }

  private requireProject(projectId: string): { primaryFolder?: string } {
    if (!PROJECT_ID.test(projectId)) throw new Error('unknown project');
    const project = this.projects.get(projectId);
    if (!project) throw new Error('unknown project');
    return project;
  }

  projectDir(projectId: string): string {
    this.requireProject(projectId);
    return join(this.configRoot, 'projects', projectId);
  }

  // ── instructions ──

  readInstructions(projectId: string): string {
    try { return readFileSync(join(this.projectDir(projectId), 'instructions.md'), 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
      throw error;
    }
  }

  writeInstructions(projectId: string, text: string): void {
    if (text.length > this.policy.maxInstructionsChars) {
      throw new Error(`Instructions are longer than ${this.policy.maxInstructionsChars} characters.`);
    }
    const dir = this.projectDir(projectId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    atomicWrite(join(dir, 'instructions.md'), text);
  }

  // ── manifest ──

  private manifestPath(projectId: string): string { return join(this.projectDir(projectId), 'knowledge.json'); }

  private readManifest(projectId: string): Manifest {
    try {
      const parsed = JSON.parse(readFileSync(this.manifestPath(projectId), 'utf8')) as Manifest;
      if (parsed?.v === 1 && Array.isArray(parsed.entries)) return parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        debug.log('project.knowledge', 'manifest-unreadable', { reason: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
      }
    }
    return { v: 1, entries: [] };
  }

  private writeManifest(projectId: string, manifest: Manifest): void {
    const dir = this.projectDir(projectId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    atomicWrite(this.manifestPath(projectId), JSON.stringify(manifest, null, 2));
  }

  list(projectId: string): KnowledgeEntry[] { return this.readManifest(projectId).entries; }

  // ── add / remove ──

  /** Store an uploaded file (drag & drop) under the project and index it. */
  async addUpload(projectId: string, rawName: string, bytes: Uint8Array): Promise<KnowledgeEntry> {
    const name = safeUploadName(rawName);
    if (!name) throw new Error('Invalid file name.');
    if (!isSupportedKnowledgeFile(name)) throw new Error(`Unsupported file type: ${extname(name) || name}`);
    if (bytes.byteLength > this.policy.maxFileBytes) throw new Error(`File is larger than ${formatBytes(this.policy.maxFileBytes)}.`);
    const filesDir = join(this.projectDir(projectId), 'files');
    mkdirSync(filesDir, { recursive: true, mode: 0o700 });
    const target = join(filesDir, name);
    const existing = this.list(projectId).find((e) => e.source === target);
    if (existing) this.remove(projectId, existing.id); // re-upload of the same name replaces it
    atomicWrite(target, bytes);
    return this.addEntry(projectId, { name, source: target, type: 'file', origin: 'upload' });
  }

  /** Reference an existing file or folder (absolute, already authorized by the caller) and index it. */
  async addPath(projectId: string, absPath: string): Promise<KnowledgeEntry> {
    if (!isAbsolute(absPath)) throw new Error('Path must be absolute.');
    const source = realpathSync(absPath);
    const st = statSync(source);
    const type = st.isDirectory() ? 'folder' : 'file';
    if (type === 'file' && !isSupportedKnowledgeFile(source)) throw new Error(`Unsupported file type: ${extname(source) || basename(source)}`);
    const existing = this.list(projectId).find((e) => e.source === source);
    if (existing) { await this.sync(projectId, { force: true }); return this.list(projectId).find((e) => e.id === existing.id) ?? existing; }
    return this.addEntry(projectId, { name: basename(source), source, type, origin: 'path' });
  }

  /**
   * DESKTOP-PROJECT-CONTEXT — register an existing folder/file (already authorized by the caller) WITHOUT indexing now: the turn
   * builder is synchronous, so the receptor registers the project's `context/` folder here and the next sync indexes it.
   * Idempotent: an entry for the same source is returned as it is.
   */
  ensurePath(projectId: string, absPath: string): KnowledgeEntry {
    if (!isAbsolute(absPath)) throw new Error('Path must be absolute.');
    const source = realpathSync(absPath);
    const existing = this.list(projectId).find((e) => e.source === source);
    if (existing) return existing;
    const type = statSync(source).isDirectory() ? 'folder' : 'file';
    const manifest = this.readManifest(projectId);
    const entry: KnowledgeEntry = {
      name: basename(source), source, type, origin: 'path',
      id: createHash('sha256').update(`${projectId}\0${source}`).digest('hex').slice(0, 12),
      addedAt: this.now().toISOString(),
      status: 'pending', bytes: 0, chunks: 0, files: 0, fileStates: {},
    };
    manifest.entries = [...manifest.entries.filter((e) => e.id !== entry.id), entry];
    this.writeManifest(projectId, manifest);
    debug.log('project.knowledge', 'added', { type: entry.type, origin: entry.origin, via: 'context-folder' });
    return entry;
  }

  private async addEntry(projectId: string, base: Pick<KnowledgeEntry, 'name' | 'source' | 'type' | 'origin'>): Promise<KnowledgeEntry> {
    const manifest = this.readManifest(projectId);
    const entry: KnowledgeEntry = {
      ...base,
      id: createHash('sha256').update(`${projectId}\0${base.source}`).digest('hex').slice(0, 12),
      addedAt: this.now().toISOString(),
      status: 'pending', bytes: 0, chunks: 0, files: 0, fileStates: {},
    };
    manifest.entries = [...manifest.entries.filter((e) => e.id !== entry.id), entry];
    this.writeManifest(projectId, manifest);
    debug.log('project.knowledge', 'added', { type: entry.type, origin: entry.origin });
    await this.sync(projectId, { force: true });
    return this.list(projectId).find((e) => e.id === entry.id) ?? entry;
  }

  remove(projectId: string, entryId: string): boolean {
    if (!ENTRY_ID.test(entryId)) return false;
    const manifest = this.readManifest(projectId);
    const entry = manifest.entries.find((e) => e.id === entryId);
    if (!entry) return false;
    this.deleteChunks(projectId, entryId);
    manifest.entries = manifest.entries.filter((e) => e.id !== entryId);
    this.writeManifest(projectId, manifest);
    if (entry.origin === 'upload') rmSync(entry.source, { force: true });
    debug.log('project.knowledge', 'removed', { type: entry.type, origin: entry.origin });
    return true;
  }

  // ── index ──

  private deleteChunks(projectId: string, entryId: string, fileKey?: string): number {
    const db = this.database();
    return db.transaction(() => {
      reconcileProjectRelations(db, projectKnowledgeDomain(projectId), entryId, fileKey, [], this.now().toISOString());
      return this.deletePassages(projectId, entryId, fileKey);
    }).immediate();
  }

  private deletePassages(projectId: string, entryId: string, fileKey?: string): number {
    const db = this.database();
    const like = `project:${projectId}:${entryId}:${fileKey === undefined ? '' : `${escapeLike(fileKey)}#`}%`;
    db.prepare(`DELETE FROM docs_fts WHERE id IN (SELECT id FROM docs WHERE id LIKE ? ESCAPE '\\')`).run(like);
    return Number(db.prepare(`DELETE FROM docs WHERE id LIKE ? ESCAPE '\\'`).run(like).changes ?? 0);
  }

  private async indexFile(projectId: string, entry: KnowledgeEntry, file: string, fileKey: string, displayName: string): Promise<number> {
    return this.indexSegments(projectId, entry, file, fileKey, displayName, await extractKnowledgeSegments(file, displayName));
  }

  private indexSegments(projectId: string, entry: KnowledgeEntry, file: string, fileKey: string, displayName: string, segments: readonly KnowledgeSegment[]): number {
    const chunks = segments.flatMap((s) => chunkSegment(s, this.policy.chunkChars));
    const db = this.database();
    const ts = this.now().toISOString();
    const insDoc = db.prepare(`INSERT OR REPLACE INTO docs(id, ts, kind, sector_tags, text, source_ref, embed_model, embedding, domain)
      VALUES (?,?,?,?,?,?,?,?,?)`);
    const insFts = db.prepare(`INSERT INTO docs_fts (id, search_text) VALUES (?, ?)`);
    const domain = projectKnowledgeDomain(projectId);
    const write = db.transaction(() => {
      this.deletePassages(projectId, entry.id, fileKey);
      const claims = extname(file).toLowerCase() === '.md'
        ? segments.flatMap(({ text }) => markdownClaims(displayName, text))
        : segments.flatMap(({ claims }) => claims ?? []);
      reconcileProjectRelations(db, domain, entry.id, fileKey, claims, ts);
      chunks.forEach((chunk, i) => {
        const id = `project:${projectId}:${entry.id}:${fileKey}#${i}`;
        const v = hashEmbed(`${displayName}\n${chunk.text}`);
        // sector_tags carries the citation locator (page · sheet · lines) — the knowledge row's free tag column.
        insDoc.run(id, ts, 'project', chunk.locator, chunk.text, file, EMBED_MODEL, new Uint8Array(v.buffer, v.byteOffset, v.byteLength), domain);
        insFts.run(id, `${displayName} ${chunk.locator ?? ''}\n${chunk.text}`);
      });
    });
    write.immediate();
    return chunks.length;
  }

  private listFolderFiles(folder: string): string[] {
    const out: string[] = [];
    const walk = (dir: string): void => {
      if (out.length >= this.policy.maxFilesPerFolder) return;
      let names: string[];
      try { names = readdirSync(dir).sort(); } catch { return; }
      for (const name of names) {
        if (out.length >= this.policy.maxFilesPerFolder) return;
        if (name.startsWith('.') || SKIP_DIRS.has(name)) continue;
        const full = join(dir, name);
        let st;
        try { st = statSync(full); } catch { continue; }
        if (st.isDirectory()) walk(full);
        else if (st.isFile() && isSupportedKnowledgeFile(name)) out.push(full);
      }
    };
    walk(folder);
    return out;
  }

  /**
   * DESKTOP-PROJECT-CONTEXT — index the plain-text files of ONE entry that are new or changed, synchronously, so the very turn that
   * reads them finds them (the turn builder cannot await); a removed file loses its passages. PDF / Word / Excel stay with the async
   * sync. Answers files indexed or removed now.
   */
  indexTextNow(projectId: string, entryId: string): number {
    const manifest = this.readManifest(projectId);
    const entry = manifest.entries.find((e) => e.id === entryId);
    if (!entry) return 0;
    let st;
    try { st = statSync(entry.source); } catch { return 0; }
    const isFolder = st.isDirectory();
    const files = isFolder ? this.listFolderFiles(entry.source) : [entry.source];
    let indexed = 0;
    // a file removed since the last index loses its passages before this read searches
    const present = new Set(files.map((f) => (isFolder ? relative(entry.source, f).split(sep).join('/') : basename(f))));
    for (const key of Object.keys(entry.fileStates)) {
      if (present.has(key)) continue;
      this.deleteChunks(projectId, entry.id, key);
      const { [key]: _gone, ...rest } = entry.fileStates;
      entry.fileStates = rest;
      indexed++;
    }
    for (const file of files) {
      if (BINARY_DOC_EXTENSIONS.has(extname(file).toLowerCase())) continue;
      const fileKey = isFolder ? relative(entry.source, file).split(sep).join('/') : basename(file);
      let fst;
      try { fst = statSync(file); } catch { continue; }
      const prev = entry.fileStates[fileKey];
      if (fst.size > this.policy.maxFileBytes) {
        // grew past the limit: its old passages must not be cited as if current
        if (prev) { this.deleteChunks(projectId, entry.id, fileKey); const { [fileKey]: _big, ...rest } = entry.fileStates; entry.fileStates = rest; indexed++; }
        continue;
      }
      if (prev?.relationsIndexed && prev.mtimeMs === fst.mtimeMs && prev.size === fst.size) continue;
      try {
        const chunks = this.indexSegments(projectId, entry, file, fileKey, isFolder ? `${entry.name}/${fileKey}` : entry.name, [{ text: readFileSync(file, 'utf8'), locator: null }]);
        entry.fileStates = { ...entry.fileStates, [fileKey]: { mtimeMs: fst.mtimeMs, size: fst.size, chunks, relationsIndexed: true } };
        indexed++;
      } catch { /* the async sync records the error */ }
    }
    if (indexed === 0) return 0;
    entry.files = Object.keys(entry.fileStates).length;
    entry.chunks = Object.values(entry.fileStates).reduce((n, f) => n + f.chunks, 0);
    entry.bytes = Object.values(entry.fileStates).reduce((n, f) => n + f.size, 0);
    entry.status = 'indexed';
    entry.indexedAt = this.now().toISOString();
    const current = this.readManifest(projectId);
    current.entries = current.entries.map((e) => (e.id === entry.id ? entry : e));
    this.writeManifest(projectId, current);
    debug.log('project.knowledge', 'indexed-now', { indexed });
    return indexed;
  }

  /** Incremental sync: unchanged files cost one stat; changed files are re-chunked; removed files lose their chunks. */
  sync(projectId: string, opts: { force?: boolean } = {}): Promise<SyncResult> {
    const running = this.running.get(projectId);
    if (running) return opts.force ? running.then(() => this.sync(projectId, opts)) : running;
    const job = this.runSync(projectId, opts.force === true).finally(() => this.running.delete(projectId));
    this.running.set(projectId, job);
    return job;
  }

  /** Fire-and-forget sync, at most once per `resync_interval_seconds` (turns and the panel call this). */
  syncSoon(projectId: string): void {
    const last = this.lastSync.get(projectId) ?? 0;
    if (this.now().getTime() - last < this.policy.resyncIntervalSeconds * 1000 || this.running.has(projectId)) return;
    this.lastSync.set(projectId, this.now().getTime());
    void this.sync(projectId).catch((error) => {
      debug.log('project.knowledge', 'sync-failed', { reason: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
    });
  }

  private async runSync(projectId: string, force: boolean): Promise<SyncResult> {
    this.lastSync.set(projectId, this.now().getTime());
    const manifest = this.readManifest(projectId);
    let indexed = 0, removed = 0, unchanged = 0, failed = 0;
    for (const entry of manifest.entries) {
      let st;
      try { st = statSync(entry.source); }
      catch {
        if (entry.status !== 'missing') { this.deleteChunks(projectId, entry.id); removed++; }
        Object.assign(entry, { status: 'missing', chunks: 0, files: 0, bytes: 0, fileStates: {}, error: 'File or folder not found.' });
        continue;
      }
      const isFolder = st.isDirectory();
      const files = isFolder ? this.listFolderFiles(entry.source) : [entry.source];
      const states: Record<string, KnowledgeFileState> = {};
      const errors: string[] = [];
      for (const file of files) {
        const fileKey = isFolder ? relative(entry.source, file).split(sep).join('/') : basename(file);
        const displayName = isFolder ? `${entry.name}/${fileKey}` : entry.name;
        let fst;
        try { fst = statSync(file); } catch { continue; }
        if (fst.size > this.policy.maxFileBytes) {
          errors.push(`${fileKey}: larger than ${formatBytes(this.policy.maxFileBytes)}`);
          continue;
        }
        const prev = entry.fileStates[fileKey];
        if (!force && prev?.relationsIndexed && prev.mtimeMs === fst.mtimeMs && prev.size === fst.size) {
          states[fileKey] = prev; unchanged++; continue;
        }
        try {
          const chunks = await this.indexFile(projectId, entry, file, fileKey, displayName);
          states[fileKey] = { mtimeMs: fst.mtimeMs, size: fst.size, chunks, relationsIndexed: true };
          indexed++;
        } catch (error) {
          failed++;
          this.deleteChunks(projectId, entry.id, fileKey); // never keep stale chunks of a file we could not read
          errors.push(`${fileKey}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      for (const key of Object.keys(entry.fileStates)) {
        if (!(key in states)) { this.deleteChunks(projectId, entry.id, key); removed++; }
      }
      entry.fileStates = states;
      entry.files = Object.keys(states).length;
      entry.chunks = Object.values(states).reduce((n, s) => n + s.chunks, 0);
      entry.bytes = Object.values(states).reduce((n, s) => n + s.size, 0);
      const tooLarge = !isFolder && errors.length > 0 && st.size > this.policy.maxFileBytes;
      entry.status = tooLarge ? 'too-large' : entry.files > 0 ? 'indexed' : errors.length > 0 ? 'failed' : isFolder ? 'indexed' : 'failed';
      if (errors.length > 0) entry.error = errors.slice(0, 3).join(' · ');
      else delete entry.error;
      if (entry.status === 'indexed') entry.indexedAt = this.now().toISOString();
    }
    // Merge with the manifest as it is NOW: an entry removed meanwhile stays removed (and loses the chunks we just
    // wrote), an entry added meanwhile is kept for the next sync.
    const ours = new Map(manifest.entries.map((e) => [e.id, e]));
    const current = this.readManifest(projectId);
    const currentIds = new Set(current.entries.map((e) => e.id));
    for (const entry of manifest.entries) if (!currentIds.has(entry.id)) this.deleteChunks(projectId, entry.id);
    current.entries = current.entries.map((e) => ours.get(e.id) ?? e);
    this.writeManifest(projectId, current);
    debug.log('project.knowledge', 'synced', { indexed, removed, unchanged, failed });
    return { indexed, removed, unchanged, failed };
  }

  relations(projectId: string, from: string, direction: RelationDirection, depth: number) {
    this.requireProject(projectId);
    return projectRelationPaths(this.database(), projectKnowledgeDomain(projectId), from, direction, depth);
  }

  // ── retrieval (synchronous — the daemon's turn builder calls it inline) ──

  /**
   * Top-k chunks of ONE project (`domain = project:<id>`). Another project's files are searched only when the caller
   * names it in `alsoProjects` (an explicit cross-project suggestion) — never by default.
   */
  search(projectId: string, query: string, opts: { k?: number; alsoProjects?: readonly string[] } = {}): KnowledgeHit[] {
    if (!PROJECT_ID.test(projectId) || !query.trim()) return [];
    const projects = [projectId, ...(opts.alsoProjects ?? []).filter((id) => PROJECT_ID.test(id) && id !== projectId)];
    const domains = projects.map(projectKnowledgeDomain);
    const ph = domains.map(() => '?').join(',');
    const db = this.database();
    const k = Math.max(1, opts.k ?? this.policy.topK);
    const pool = this.policy.candidatePool;

    // PROJECT-CHAT-READ — Korean query words also search their stem (지연된 → 지연); request words are dropped.
    const groups = projectQueryTerms(query, this.policy);
    const matchIds = (match: string): string[] => {
      try {
        return (db.prepare(
          `SELECT d.id FROM docs_fts f JOIN docs d ON d.id = f.id
           WHERE docs_fts MATCH ? AND d.kind = 'project' AND d.domain IN (${ph})
           ORDER BY bm25(docs_fts) LIMIT ?`,
        ).all(match, ...domains, pool) as Array<{ id: string }>).map((r) => r.id);
      } catch { return []; /* MATCH parse failure — vector ranking alone */ }
    };
    const alt = (terms: readonly string[]): string => terms.map((t) => `"${t.replaceAll('"', '')}"*`).join(' OR ');
    const keyword = matchIds(groups.length ? alt(groups.flat()) : ftsQuery(query));
    // A chunk that holds EVERY content word of the message outranks the fused list (the 과제 sheet with «지연» rows beats an
    // index page that only shares the common word «과제»).
    const allTerms = groups.length > 1 || (groups.length === 1 && groups[0]!.length > 1)
      ? matchIds(groups.map((g) => `(${alt(g)})`).join(' AND ')) : [];

    const qv = hashEmbed(query);
    const rows = db.prepare(
      `SELECT id, embedding FROM docs WHERE kind = 'project' AND domain IN (${ph}) AND embed_model = ?`,
    ).all(...domains, EMBED_MODEL) as Array<{ id: string; embedding: Uint8Array }>;
    const sims = new Map<string, number>();
    for (const r of rows) {
      const buf = r.embedding;
      const v = buf.byteOffset % 4 === 0 ? new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4) : new Float32Array(buf.slice().buffer);
      sims.set(r.id, cosine(qv, v));
    }
    const vector = [...sims.entries()].sort((a, b) => b[1] - a[1]).slice(0, pool).map(([id]) => id);

    const keywordSet = new Set(keyword);
    const fused = new Map<string, { score: number; by: Set<'keyword' | 'vector'> }>();
    const bump = (id: string, rank: number, by: 'keyword' | 'vector'): void => {
      const cur = fused.get(id) ?? { score: 0, by: new Set() };
      cur.score += 1 / (RRF_K + rank + 1);
      cur.by.add(by);
      fused.set(id, cur);
    };
    keyword.forEach((id, i) => bump(id, i, 'keyword'));
    vector.forEach((id, i) => { if (keywordSet.has(id) || (sims.get(id) ?? 0) >= this.policy.minVectorSimilarity) bump(id, i, 'vector'); });

    const fusedOrder = [...fused.entries()].sort((a, b) => b[1].score - a[1].score);
    // every-word chunks lead even when the OR pool (filled by partial matches) did not hold them
    const firstTier = allTerms;
    const top = [
      ...firstTier.map((id) => [id, fused.get(id) ?? { score: 0, by: new Set<'keyword' | 'vector'>(['keyword']) }] as const),
      ...fusedOrder.filter(([id]) => !firstTier.includes(id)),
    ].slice(0, k);
    const get = db.prepare(`SELECT id, text, source_ref, sector_tags, domain FROM docs WHERE id = ?`);
    const hits: KnowledgeHit[] = [];
    for (const [id, { score, by }] of top) {
      const row = get.get(id) as { id: string; text: string; source_ref: string | null; sector_tags: string | null; domain: string } | null;
      if (!row) continue;
      const m = /^project:([^:]+):([0-9a-f]{12}):(.*)#\d+$/.exec(row.id);
      if (!m) continue;
      const entry = this.safeEntry(m[1]!, m[2]!);
      const fileKey = m[3]!;
      const name = entry?.type === 'folder' ? `${entry.name}/${fileKey}` : entry?.name ?? fileKey;
      hits.push({
        n: hits.length + 1, projectId: m[1]!, entryId: m[2]!, name, path: row.source_ref ?? '', locator: row.sector_tags,
        text: row.text, score, matchedBy: by.size === 2 ? 'both' : by.has('keyword') ? 'keyword' : 'vector',
      });
    }
    return hits;
  }

  private safeEntry(projectId: string, entryId: string): KnowledgeEntry | undefined {
    try { return this.list(projectId).find((e) => e.id === entryId); } catch { return undefined; }
  }

  /** The block every turn of the project carries: retrieved passages with numbered citations. Null when nothing matched. */
  turnKnowledge(projectId: string, userText: string): ProjectTurnKnowledge | null {
    const hits = this.search(projectId, userText);
    if (hits.length === 0) return null;
    const head = 'Project knowledge — passages retrieved from this project\'s files for the current message. '
      + 'Use them when they are relevant and cite them as [n] with the file name (and page when given). '
      + 'If they do not answer the question, say so instead of guessing.';
    const parts: string[] = [head];
    let used = head.length;
    const kept: KnowledgeHit[] = [];
    for (const hit of hits) {
      const label = `[${hit.n}] ${citationLabel(hit)}`;
      const room = this.policy.maxContextChars - used - label.length - 2;
      if (room < 80) break;
      const text = hit.text.length > room ? `${hit.text.slice(0, room - 1)}…` : hit.text;
      parts.push(`${label}\n${text}`);
      used += label.length + text.length + 2;
      kept.push(hit);
    }
    this.syncSoon(projectId);
    return { block: parts.join('\n\n'), hits: kept };
  }

  /** Panel instructions as a system-level preamble block (empty → undefined). */
  instructionsBlock(projectId: string): string | undefined {
    const text = this.readInstructions(projectId).trim();
    return text ? `Project instructions (set in the Elanous Project panel):\n${text}` : undefined;
  }
}

function atomicWrite(path: string, data: string | Uint8Array): void {
  const temp = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
  writeFileSync(temp, data, { mode: 0o600 });
  renameSync(temp, path);
}

/**
 * PROJECT-CHAT-READ — the content words of a message, each with the alternatives the keyword index is searched by:
 * the word itself and, for a word ending in a policy suffix, its stem (longest suffix first · the stem keeps 2+ letters).
 * Request words (policy stop words) and one-letter words are dropped. Empty when nothing is left (the caller falls back).
 */
export function projectQueryTerms(query: string, policy: Pick<ProjectKnowledgePolicy, 'querySuffixes' | 'queryStopWords'>): string[][] {
  const stop = new Set(policy.queryStopWords);
  const groups: string[][] = [];
  for (const raw of query.toLowerCase().split(/[^\p{L}\p{N}_-]+/u)) {
    const word = raw.replace(/^-+|-+$/g, '');
    if (word.length < 2 || stop.has(word)) continue;
    const alts = [word];
    if (/[가-힣]$/u.test(word)) {
      const suffix = policy.querySuffixes.find((s) => word.endsWith(s) && word.length - s.length >= 2);
      if (suffix) {
        const stem = word.slice(0, -suffix.length);
        if (!stop.has(stem)) alts.push(stem);
      }
    }
    if (!groups.some((g) => g[0] === word)) groups.push(alts);
  }
  return groups;
}

export function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(n % (1024 * 1024) === 0 ? 0 : 1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

let shared: ProjectKnowledge | null = null;
let sharedKey = '';

/** The process-wide store for the current config dir and knowledge DB (re-created when either changes — tests). */
export function getProjectKnowledge(): ProjectKnowledge {
  const key = `${getElanousConfigDir()}\0${knowledgeDbPath()}`;
  if (!shared || sharedKey !== key) {
    shared?.close();
    shared = new ProjectKnowledge();
    sharedKey = key;
  }
  return shared;
}
