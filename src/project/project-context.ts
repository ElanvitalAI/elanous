// DESKTOP-PROJECT-CONTEXT (대표 12-06 19:0x «프로젝트 기능도 완성하고, 그 프로젝트 안에 맥락 자료를 넣어 두고» ·
// 내부 문서 `DESKTOP-SHELL-REDESIGN` §5h) — the project-context RECEPTOR: one door through which a project's chats and the
// Elan organs working in it read the project's context.
//
// S: a project = a folder ⊕ its conversations. Its context lives in three places: instruction files at the folder root
//    (AGENTS.md · CLAUDE.md · CONTEXT-INDEX.md), the `context/` folder a person (or another hand) fills, and pinned knowledge files
//    (Project panel uploads · added paths — project-knowledge.ts).
// C: chat turns read AGENTS.md and the pinned knowledge only — `context/` was invisible until someone added it by hand, CLAUDE.md
//    and CONTEXT-INDEX.md were never read, an Elan organ working in the folder read nothing, and nobody could see WHICH files a turn
//    actually read.
// Q: one place that says what the context is, that every reader (chat turn · organ) uses the same way — without hand-written hints
//    in a prompt — and that leaves evidence of each read?
// A: this receptor. The reader names only WHERE it is (its session's project · its working folder → the project registered for it);
//    the receptor answers what the world holds there: instruction files whole, the `context/` folder registered as knowledge (and so
//    retrieved per message with numbered citations), and an evidence row «Read: <file>» per read in
//    <config>/projects/<id>/context-reads.jsonl. Names and numbers = graphs/policies/project-context.yaml.
//
// 세 얼굴: 관측 = the evidence rows (GET /v1/projects/:id/context · the Project screen «Read recently») ⊕ debug.log('project.context') ·
//          판단 근거 = the policy's instruction list ⊕ the knowledge retrieval (BM25 ⊕ cosine RRF, project-knowledge.yaml) ·
//          수복과 인계 = a missing or unreadable file is skipped and named in `skipped`, a failed index keeps its status in the manifest
//          and the next sync retries — reading context never breaks a turn or an organ (callers fail soft).
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parse as parseYaml } from 'yaml';
import { debug } from '../debug/log.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { getProjectKnowledge, isSupportedKnowledgeFile, safeUploadName, type KnowledgeHit, type ProjectKnowledge } from './project-knowledge.js';
import { ProjectStore, type Project } from './project-store.js';

// ── policy ──────────────────────────────────────────────────────────

export interface ProjectContextPolicy {
  readonly instructionFiles: readonly string[];
  readonly contextFolder: string;
  readonly stateFile: string;
  readonly maxInstructionChars: number;
  readonly maxStateChars: number;
  readonly maxStateSteps: number;
  readonly maxReadRows: number;
}

/** A relative path of plain names (no absolute path, no `..`, no dot-folders). */
function plainRelative(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`project-context policy: ${field} must be a non-empty string`);
  if (isAbsolute(value) || value.startsWith('~')) throw new Error(`project-context policy: ${field} must be relative`);
  const parts = value.split(/[\\/]/);
  if (parts.some((p) => p === '' || p === '.' || p === '..' || p.startsWith('.'))) throw new Error(`project-context policy: ${field} must be plain names`);
  return parts.join('/');
}

export function parseProjectContextPolicy(raw: unknown): ProjectContextPolicy {
  const doc = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  if (doc.version !== 1) throw new Error('project-context policy: version must be 1');
  const body = doc.project_context;
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('project-context policy: missing project_context');
  const p = body as Record<string, unknown>;
  if (!Array.isArray(p.instruction_files)) throw new Error('project-context policy: instruction_files must be a list');
  const instructionFiles = p.instruction_files.map((f, i) => plainRelative(f, `instruction_files[${i}]`));
  const int = (key: string): number => {
    const v = p[key];
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) throw new Error(`project-context policy: ${key} must be a positive integer`);
    return v;
  };
  const optInt = (key: string, fallback: number): number => {
    const v = p[key];
    if (v === undefined) return fallback;
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) throw new Error(`project-context policy: ${key} must be a positive integer`);
    return v;
  };
  return {
    instructionFiles,
    contextFolder: plainRelative(p.context_folder, 'context_folder'),
    stateFile: p.state_file === undefined ? 'STATE.md' : plainRelative(p.state_file, 'state_file'),
    maxInstructionChars: int('max_instruction_chars'),
    maxStateChars: optInt('max_state_chars', 8000),
    maxStateSteps: optInt('max_state_steps', 5),
    maxReadRows: int('max_read_rows'),
  };
}

export function projectContextPolicyPath(root = resolve(import.meta.dir, '../..')): string {
  return join(root, 'graphs', 'policies', 'project-context.yaml');
}

export function loadProjectContextPolicy(path = projectContextPolicyPath()): ProjectContextPolicy {
  return parseProjectContextPolicy(parseYaml(readFileSync(path, 'utf8')));
}

// ── shapes ──────────────────────────────────────────────────────────

/** Who read the context: a chat turn (its conversation) or an Elan organ (its id). */
export type ContextReader = { readonly kind: 'chat'; readonly sessionId: string } | { readonly kind: 'organ'; readonly organ: string };

export interface ContextFileView {
  /** Path relative to the project folder ('/'-separated) — or the pinned file's name when it lives outside the folder. */
  readonly file: string;
  readonly kind: 'instructions' | 'context' | 'pinned';
  readonly bytes: number;
}

export interface InstructionFile { readonly file: string; readonly path: string; readonly text: string; readonly cut: boolean }

/** One read of the project's context: what the reader received and the evidence it left. */
export interface ProjectContextReading {
  readonly projectId: string;
  readonly projectName: string;
  /** Null = a project with no folder (its pinned files only). */
  readonly folder: string | null;
  readonly instructions: readonly InstructionFile[];
  readonly passages: readonly KnowledgeHit[];
  /** The passages as a numbered-citation block (project-knowledge.ts turnKnowledge) — undefined when nothing matched. */
  readonly passagesBlock?: string;
  /** Files read, in order (instruction files first, then the files the passages came from) — each once. */
  readonly files: readonly string[];
  /** «Read: <file>» — the evidence lines shown in the turn / organ log. */
  readonly evidence: readonly string[];
  /** Instruction files (each under its file name) ⊕ the passages block — what an organ hands its Elans. Empty = nothing read. */
  readonly block: string;
}

export interface ContextReadRow { readonly at: string; readonly by: 'chat' | 'organ'; readonly ref: string; readonly files: readonly string[] }

export type WorkStepStatus = 'done' | 'failed' | 'aborted' | 'timeout' | 'empty';

export interface WorkStepState {
  readonly stepId?: string;
  readonly by: 'chat' | 'organ';
  readonly ref: string;
  readonly brain?: string;
  readonly status: WorkStepStatus;
  readonly goal?: string;
  readonly summary: string;
  readonly next?: string;
  readonly files?: readonly string[];
  readonly at?: string;
}

export interface StateNoteResult {
  readonly ok: boolean;
  readonly path?: string;
  readonly written?: boolean;
  readonly reason?: string;
}

export const evidenceLine = (file: string): string => `Read: ${file}`;

/** Scrub keys, login credentials, and tokens before writing the folder state note. */
export function scrubStateText(input: string): string {
  const base = redactSecretText(input);
  return base
    .replace(/\b(passphrase|passcode|login(?:[_-]?(?:user|name|id|pass|key))?)\b(\s*[:=]\s*)(["']?)[^\s"',;)]+/gi, '$1$2$3***')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ── receptor ────────────────────────────────────────────────────────

/** A dropped file whose name is already in the context folder (the API answers 409 — remove or rename it first). */
export class ContextFileExistsError extends Error {
  constructor(readonly file: string) { super(`${file} is already in this project. Rename the file or remove the old one first.`); }
}

export interface ProjectContextReceptorOptions {
  readonly configRoot?: string;
  readonly policy?: ProjectContextPolicy;
  readonly knowledge?: ProjectKnowledge;
  readonly now?: () => Date;
}

export class ProjectContextReceptor {
  readonly policy: ProjectContextPolicy;
  private readonly configRoot: string;
  private readonly projects: ProjectStore;
  private readonly knowledgeStore: () => ProjectKnowledge;
  private readonly now: () => Date;

  constructor(opts: ProjectContextReceptorOptions = {}) {
    this.configRoot = opts.configRoot ?? getElanousConfigDir();
    this.policy = opts.policy ?? loadProjectContextPolicy();
    this.projects = new ProjectStore(this.configRoot);
    this.knowledgeStore = opts.knowledge ? () => opts.knowledge! : getProjectKnowledge;
    this.now = opts.now ?? (() => new Date());
  }

  private project(projectId: string): (Project & { primaryFolder: string }) | null {
    const p = this.projects.get(projectId);
    if (!p?.primaryFolder) return null;
    try { if (!statSync(p.primaryFolder).isDirectory()) return null; } catch { return null; }
    return p as Project & { primaryFolder: string };
  }

  /** The project registered for a working folder (the folder itself or any folder inside it) — the organ's «where am I». */
  projectForFolder(folder: string): Project | null {
    try { return this.projects.suggestForFolder(folder); } catch { return null; }
  }

  /** The project's context folder (absolute) — made on request (`create`), else null when it does not exist. */
  contextFolder(projectId: string, o: { create?: boolean } = {}): string | null {
    const p = this.project(projectId);
    if (!p) return null;
    const dir = join(p.primaryFolder, ...this.policy.contextFolder.split('/'));
    if (o.create) mkdirSync(dir, { recursive: true });
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return null;
    // the context folder must resolve inside the project folder: a context/ link to another place is not this project's context
    try {
      const inside = relative(realpathSync(p.primaryFolder), realpathSync(dir));
      if (inside.startsWith('..') || isAbsolute(inside)) {
        debug.log('project.context', 'context-outside-project', {}, { level: 'warn' });
        return null;
      }
    } catch { return null; }
    return dir;
  }

  /** Register the context folder as project knowledge (idempotent · no indexing now). True when it is registered. */
  ensureRegistered(projectId: string): boolean {
    const dir = this.contextFolder(projectId);
    if (!dir) { this.dropStaleContextEntry(projectId); return false; }
    try {
      const store = this.knowledgeStore();
      const entry = store.ensurePath(projectId, dir);
      // new or changed text files are indexed now — the read that follows finds them (binary documents: the async sync)
      store.indexTextNow(projectId, entry.id);
      return true;
    }
    catch (error) {
      debug.log('project.context', 'register-failed', { reason: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
      return false;
    }
  }

  /** The context folder is gone or now points outside the project: its earlier auto-registered entry (and passages) go too. */
  private dropStaleContextEntry(projectId: string): void {
    const p = this.project(projectId);
    if (!p) return;
    let store: ProjectKnowledge;
    try { store = this.knowledgeStore(); } catch { return; }
    let realFolder: string;
    try { realFolder = realpathSync(p.primaryFolder); } catch { return; }
    const expected = join(realFolder, ...this.policy.contextFolder.split('/'));
    for (const e of store.list(projectId)) {
      if (e.origin !== 'path' || e.type !== 'folder') continue;
      // only the auto entry = the folder at the policy's place (registered only while it resolved inside the project) — a
      // folder the person pinned elsewhere is never touched
      if (e.source === expected) {
        store.remove(projectId, e.id);
        debug.log('project.context', 'stale-context-dropped', {});
      }
    }
  }

  /** Register ⊕ index now (the Project screen after an add · a sim). */
  async prepare(projectId: string): Promise<void> {
    if (this.ensureRegistered(projectId)) await this.knowledgeStore().sync(projectId, { force: true });
  }

  /** Put a dropped file into the project's context folder (made when missing) and index it. Answers the file's relative path. */
  async addContextFile(projectId: string, rawName: string, bytes: Uint8Array): Promise<string> {
    const name = safeUploadName(rawName);
    if (!name) throw new Error('Invalid file name.');
    if (!isSupportedKnowledgeFile(name)) throw new Error(`This file type cannot be read as context: ${name}`);
    const knowledge = this.knowledgeStore();
    if (bytes.byteLength > knowledge.policy.maxFileBytes) throw new Error('This file is too large to read as context.');
    const p = this.project(projectId);
    const dir = this.contextFolder(projectId, { create: true });
    if (!p) throw new Error('This project has no folder.');
    if (!dir) throw new Error(`The ${this.policy.contextFolder} folder of this project points outside it. Fix the link or remove it.`);
    // the context folder must stay inside the project folder (a symlinked context/ pointing elsewhere is refused)
    const realDir = realpathSync(dir); const realFolder = realpathSync(p.primaryFolder);
    const inside = relative(realFolder, realDir);
    if (inside.startsWith('..') || isAbsolute(inside)) throw new Error(`The ${this.policy.contextFolder} folder points outside this project.`);
    // never overwrite: «wx» refuses an existing file and a symlink at that name alike
    try { writeFileSync(join(realDir, name), bytes, { flag: 'wx' }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new ContextFileExistsError(`${this.policy.contextFolder}/${name}`);
      throw error;
    }
    debug.log('project.context', 'file-added', { bytes: bytes.byteLength });
    await this.prepare(projectId);
    return `${this.policy.contextFolder}/${name}`;
  }

  private relativeName(folder: string, path: string): string {
    let base = folder; let target = path;
    try { base = realpathSync(folder); target = realpathSync(path); } catch { /* keep as given */ }
    const rel = relative(base, target);
    return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep).join('/') : basename(path);
  }

  /** Every context file of the project (instruction files · context folder · pinned knowledge), for the Project screen. */
  files(projectId: string): ContextFileView[] {
    const p = this.project(projectId);
    if (!p) {
      // a project with no folder: its pinned files only
      try { return this.knowledgeStore().list(projectId).map((e) => ({ file: e.name, kind: 'pinned' as const, bytes: e.bytes })); }
      catch { return []; }
    }
    const out: ContextFileView[] = [];
    const seen = new Set<string>();
    const push = (file: string, kind: ContextFileView['kind'], bytes: number): void => {
      if (seen.has(file)) return; seen.add(file); out.push({ file, kind, bytes });
    };
    // the same files the reads use (inside the project only)
    for (const f of this.instructionFiles(p.primaryFolder).files) push(f.file, 'instructions', Buffer.byteLength(f.text));
    const dir = this.contextFolder(projectId);
    if (dir) {
      const walk = (d: string): void => {
        let names: string[];
        try { names = readdirSync(d).sort(); } catch { return; }
        for (const name of names) {
          if (name.startsWith('.')) continue;
          const full = join(d, name);
          let st;
          try { st = lstatSync(full); } catch { continue; }
          if (st.isSymbolicLink()) continue; // never follow links while listing (no cycles · nothing outside the folder)
          if (st.isDirectory()) walk(full);
          else if (st.isFile() && isSupportedKnowledgeFile(name)) push(this.relativeName(p.primaryFolder, full), 'context', st.size);
        }
      };
      walk(dir);
    }
    let pinned: ReturnType<ProjectKnowledge['list']> = [];
    try { pinned = this.knowledgeStore().list(projectId); } catch { pinned = []; }
    const ctxReal = dir ? (() => { try { return realpathSync(dir); } catch { return dir; } })() : null;
    for (const e of pinned) if (e.source !== ctxReal) push(this.relativeName(p.primaryFolder, e.source), 'pinned', e.bytes);
    return out;
  }

  /** The rule files are the person's own: they are read here and never written, joined or tidied. A chat reads every one of them. */
  private instructionFiles(folder: string): { files: InstructionFile[]; skipped: string[] } {
    const files: InstructionFile[] = []; const skipped: string[] = [];
    const seenSources = new Set<string>();
    const seenTexts = new Set<string>();
    let realFolder: string;
    try { realFolder = realpathSync(folder); } catch { return { files, skipped }; }
    const candidates = this.policy.instructionFiles.includes(this.policy.stateFile)
      ? this.policy.instructionFiles
      : [...this.policy.instructionFiles, this.policy.stateFile];
    for (const rel of candidates) {
      const path = join(folder, ...rel.split('/'));
      // an instruction file must resolve inside the project (a context/ or file link to another place is not this project's)
      try {
        const inside = relative(realFolder, realpathSync(path));
        if (inside.startsWith('..') || isAbsolute(inside)) { skipped.push(rel); continue; }
      } catch { continue; }
      let text: string;
      try {
        const sourcePath = realpathSync(path);
        if (seenSources.has(sourcePath)) continue;
        seenSources.add(sourcePath);
        text = readFileSync(sourcePath, 'utf8');
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') skipped.push(rel);
        continue;
      }
      if (!text.trim() || seenTexts.has(text)) continue;
      seenTexts.add(text);
      const cut = text.length > this.policy.maxInstructionChars;
      files.push({ file: rel, path, text: cut ? `${text.slice(0, this.policy.maxInstructionChars)}\n… (cut)` : text, cut });
    }
    return { files, skipped };
  }

  /** The instruction files of a project (whole) — the chat's system-level preamble reads these. */
  instructions(projectId: string): InstructionFile[] {
    const p = this.project(projectId);
    return p ? this.instructionFiles(p.primaryFolder).files : [];
  }

  /**
   * One read: instruction files ⊕ the passages retrieved for `query` (the message · the organ's goal) — and one evidence row.
   * Null when the project does not exist. Synchronous (the daemon's turn builder calls it inline).
   */
  read(projectId: string, query: string, by: ContextReader): ProjectContextReading | null {
    let record: Project | null = null;
    try { record = this.projects.get(projectId); } catch { record = null; }
    if (!record) return null;
    // a project without a (live) folder still has its pinned files — read and evidenced the same way
    const p = this.project(projectId);
    const folder = p?.primaryFolder ?? null;
    if (folder) this.ensureRegistered(projectId);
    let panelInstructions: string | undefined;
    try { panelInstructions = this.knowledgeStore().instructionsBlock(projectId); }
    catch (error) {
      debug.log('project.context', 'instructions-unavailable', { reason: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
    }
    const { files: instructions, skipped } = folder
      ? this.instructionFiles(folder)
      : { files: [] as InstructionFile[], skipped: [] as string[] };
    let passages: KnowledgeHit[] = []; let passagesBlock: string | undefined;
    if (query.trim()) {
      try {
        const store = this.knowledgeStore();
        const turn = store.turnKnowledge(projectId, query);
        if (turn) { passages = [...turn.hits]; passagesBlock = turn.block; }
        // files dropped straight into the folder or changed since the last index: re-checked now for the next read
        // (the Project screen, a context API add and an organ's read index before reading — prepare())
        store.syncSoon(projectId);
      } catch (error) {
        debug.log('project.context', 'retrieval-failed', { reason: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
      }
    }
    const files: string[] = [];
    for (const f of instructions) if (!files.includes(f.file)) files.push(f.file);
    for (const hit of passages) {
      const file = folder && hit.path ? this.relativeName(folder, hit.path) : hit.name;
      if (!files.includes(file)) files.push(file);
    }
    const panelBody = panelInstructions?.replace(/^Project instructions \(set in the Elanous Project panel\):\n/u, '').trim() ?? '';
    const visibleInstructions = panelBody
      ? instructions.filter((f) => !((f.file === 'AGENTS.md' || f.file === 'CLAUDE.md') && f.text.trim() === panelBody))
      : instructions;
    const block = [
      ...visibleInstructions.map((f) => `Project instructions (${f.file}):\n${f.text}`),
      ...(panelInstructions ? [panelInstructions] : []),
      ...(passagesBlock ? [passagesBlock] : []),
    ].join('\n\n');
    const reading: ProjectContextReading = {
      projectId, projectName: record.name, folder, instructions, passages,
      ...(passagesBlock ? { passagesBlock } : {}), files, evidence: files.map(evidenceLine), block,
    };
    if (files.length) this.record(projectId, { at: this.now().toISOString(), by: by.kind, ref: by.kind === 'chat' ? by.sessionId : by.organ, files });
    debug.log('project.context', 'read', { by: by.kind, files: files.length, passages: passages.length, skipped: skipped.length });
    return reading;
  }

  private readsPath(projectId: string): string { return join(this.configRoot, 'projects', projectId, 'context-reads.jsonl'); }

  private record(projectId: string, row: ContextReadRow): void {
    try {
      const path = this.readsPath(projectId);
      mkdirSync(join(this.configRoot, 'projects', projectId), { recursive: true, mode: 0o700 });
      appendFileSync(path, `${JSON.stringify(row)}\n`, { mode: 0o600 });
      const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean);
      if (lines.length > this.policy.maxReadRows) writeFileSync(path, `${lines.slice(-this.policy.maxReadRows).join('\n')}\n`, { mode: 0o600 });
    } catch (error) {
      debug.log('project.context', 'record-failed', { reason: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
    }
  }

  /** The evidence rows, newest first (at most `limit`). */
  reads(projectId: string, limit = 20): ContextReadRow[] {
    let text = '';
    try { text = readFileSync(this.readsPath(projectId), 'utf8'); } catch { return []; }
    const rows: ContextReadRow[] = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line) as ContextReadRow;
        if ((r.by === 'chat' || r.by === 'organ') && typeof r.ref === 'string' && Array.isArray(r.files)) rows.push(r);
      } catch { /* a torn line is skipped */ }
    }
    return rows.reverse().slice(0, Math.max(0, limit));
  }

  /**
   * CHAT-STATE-IN-FOLDER — update the folder's state note at the end of a work step so a new chat with any AI brain
   * can continue from it. Never stores keys, login credentials, or other secrets; writes atomically via temp+rename.
   */
  recordStepState(projectId: string, step: WorkStepState): StateNoteResult {
    const p = this.project(projectId);
    if (!p) return { ok: false, reason: 'no-project-folder' };
    const statePath = join(p.primaryFolder, ...this.policy.stateFile.split('/'));
    const parent = dirname(statePath);
    try {
      mkdirSync(parent, { recursive: true });
      const realFolder = realpathSync(p.primaryFolder);
      const realParent = realpathSync(parent);
      const inside = relative(realFolder, realParent);
      if (inside.startsWith('..') || isAbsolute(inside)) {
        debug.log('project.context', 'state-outside-project', {}, { level: 'warn' });
        return { ok: false, reason: 'state-outside-project' };
      }
      let there = false;
      try {
        const st = lstatSync(statePath);
        there = true;
        if (st.isSymbolicLink() || !st.isFile()) return { ok: false, reason: 'unsafe-state-path' };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return { ok: false, reason: 'state-stat-failed' };
      }

      const at = step.at ?? this.now().toISOString();
      const brainLabel = scrubStateText(step.brain || step.ref || step.by);
      const refLabel = scrubStateText(step.ref || step.by);
      const goal = step.goal ? scrubStateText(step.goal).slice(0, 400) : '';
      const summary = scrubStateText(step.summary || (step.status === 'done' ? 'Step completed.' : `Step ${step.status}.`)).slice(0, 1200);
      const next = step.next ? scrubStateText(step.next).slice(0, 400) : '';
      const files = (step.files ?? []).map((f) => scrubStateText(f)).filter(Boolean);
      const stepId = step.stepId ? scrubStateText(step.stepId).replace(/-->/g, '') : '';

      const existingState = this.readStateText(statePath);
      // Only a note that begins as the one written below is Elanous's own. Any other file of this name is the person's (or cannot be
      // read): a rewrite would drop its task lists and cut it at the limit.
      if (there && !/^# Project State\r?\n\r?\n- \*\*Updated:\*\* \d{4}-\d\d-\d\dT/.test(existingState)) {
        return { ok: true, path: statePath, written: false, reason: 'not-our-file' };
      }
      const existingLines = this.readStateStepLines(existingState);
      if (stepId && existingLines.some((line) => line.includes(`<!-- step:${stepId} -->`))) {
        return { ok: true, path: statePath, written: false, reason: 'duplicate-step' };
      }

      const parts = [
        goal ? `Goal: ${goal}` : '',
        `Result: ${summary}`,
        next ? `Next: ${next}` : '',
      ].filter(Boolean).join(' | ');
      const stepTag = stepId ? ` <!-- step:${stepId} -->` : '';
      const newLine = `- [${at}] **${step.status}** (${step.by} · ${brainLabel} · ref:${refLabel}) — ${parts}${stepTag}`;
      const stripTs = (line: string) => line.replace(/^- \[[^\]]+\]\s*/, '');
      if (!stepId && existingLines.length > 0 && stripTs(existingLines[0]!) === stripTs(newLine)) {
        return { ok: true, path: statePath, written: false, reason: 'duplicate-step' };
      }

      const recentLines = [newLine, ...existingLines].slice(0, this.policy.maxStateSteps);
      const header = [
        '# Project State',
        '',
        `- **Updated:** ${at}`,
        `- **Project:** ${scrubStateText(p.name)}`,
        `- **Last step:** ${step.status} (${step.by} · ${brainLabel})`,
        ...(goal ? [`- **Current goal:** ${goal}`] : []),
        `- **Summary:** ${summary}`,
        ...(next ? [`- **Next:** ${next}`] : []),
        ...(files.length ? [`- **Files:** ${files.join(', ')}`] : []),
      ];
      const preservedNotes = this.readStateNotes(existingState);
      // Bound only our generated material. Never truncate or redact the person's bytes.
      const limit = this.policy.maxStateChars;
      const heading = '\n## Recent steps\n';
      const endMarker = '<!-- Elanous recent steps end -->\n';
      let generatedHeader = redactSecretText(header.join('\n'));
      const firstStepSize = redactSecretText(recentLines[0] ?? '').length + 1;
      const headerBudget = Math.max(0, limit - heading.length - endMarker.length - firstStepSize);
      if (generatedHeader.length > headerBudget) {
        // Cut at a line boundary so the next update can still identify the header.
        const prefix = generatedHeader.slice(0, headerBudget);
        generatedHeader = prefix.slice(0, Math.max(0, prefix.lastIndexOf('\n')));
      }
      let generated = generatedHeader + heading;
      for (const line of recentLines) {
        const safeLine = redactSecretText(line) + '\n';
        if (generated.length + safeLine.length + endMarker.length > limit) break;
        generated += safeLine;
      }
      const content = generated + endMarker + preservedNotes;

      const tmpPath = join(parent, `.${basename(statePath)}.${process.pid}.${randomUUID()}.tmp`);
      try {
        writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o644 });
        renameSync(tmpPath, statePath);
      } catch (err) {
        try { unlinkSync(tmpPath); } catch { /* ignore cleanup failure */ }
        throw err;
      }
      debug.log('project.context', 'state-updated', { by: step.by, status: step.status, steps: recentLines.length });
      return { ok: true, path: statePath, written: true };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      debug.log('project.context', 'state-write-failed', { reason }, { level: 'warn' });
      return { ok: false, reason };
    }
  }

  private readStateText(statePath: string): string {
    try { return readFileSync(statePath, 'utf8'); } catch { return ''; }
  }

  // Legacy notes have no ownership markers. Recognize only the generated header at
  // the start and the contiguous, generated-looking entries under Recent steps.
  private stateGeneratedSpans(text: string): { headerEnd: number; stepsStart: number; stepsEnd: number } {
    const header = /^# Project State\n\n(?:- \*\*(?:Updated|Project|Last step|Current goal|Summary|Next|Files):\*\*[^\n]*\n)*/.exec(text);
    const headerEnd = header?.[0].length ?? 0;
    const stepPattern = /- \[[^\]\n]+\] \*\*(?:done|failed|[^*\n]+)\*\* \([^\n]* · [^\n]* · ref:[^\n]*\) — [^\n]*\n/g;
    const headingPattern = /^## Recent steps\n/gm;
    headingPattern.lastIndex = headerEnd;
    let heading: RegExpExecArray | null;
    while ((heading = headingPattern.exec(text))) {
      const bodyStart = headingPattern.lastIndex;
      stepPattern.lastIndex = bodyStart;
      const marker = '<!-- Elanous recent steps end -->\n';
      const first = stepPattern.exec(text);
      if ((!first || first.index !== bodyStart) && !text.startsWith(marker, bodyStart)) continue;
      let end = first?.index === bodyStart ? stepPattern.lastIndex : bodyStart;
      while (true) {
        stepPattern.lastIndex = end;
        const next = stepPattern.exec(text);
        if (!next || next.index !== end) break;
        end = stepPattern.lastIndex;
      }
      if (text.startsWith(marker, end)) end += marker.length;
      return { headerEnd, stepsStart: heading.index, stepsEnd: end };
    }
    return { headerEnd, stepsStart: text.length, stepsEnd: text.length };
  }

  private readStateStepLines(text: string): string[] {
    const { stepsStart, stepsEnd } = this.stateGeneratedSpans(text);
    return text.slice(stepsStart, stepsEnd).split('\n').slice(1).filter((line) => line.startsWith('- ['));
  }

  private readStateNotes(text: string): string {
    const { headerEnd, stepsStart, stepsEnd } = this.stateGeneratedSpans(text);
    return text.slice(headerEnd, stepsStart) + text.slice(stepsEnd);
  }

}

let shared: ProjectContextReceptor | null = null;
let sharedKey = '';

/** The process-wide receptor for the current config dir (re-created when it changes — tests). */
export function getProjectContextReceptor(): ProjectContextReceptor {
  const key = getElanousConfigDir();
  if (!shared || sharedKey !== key) { shared = new ProjectContextReceptor(); sharedKey = key; }
  return shared;
}

/**
 * The Elan organ's receptor: the organ names only its working folder; the project registered for it answers. Null when the folder
 * belongs to no project, or reading fails (an organ never breaks on context).
 */
export function organProjectContext(cwd: string, goal: string, organ: string, receptor?: ProjectContextReceptor): ProjectContextReading | null {
  try {
    const r = receptor ?? getProjectContextReceptor();
    const project = r.projectForFolder(cwd);
    return project ? r.read(project.id, goal, { kind: 'organ', organ }) : null;
  } catch (error) {
    debug.log('project.context', 'organ-read-failed', { reason: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
    return null;
  }
}
