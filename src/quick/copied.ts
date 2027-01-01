import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import policyPack from '../../graphs/policies/copied-things.yaml';
import { redactSecretText } from '../debug/secret-redaction.js';
import { startClipboardHistory, type ClipboardHistory, type ClipboardHistoryDependencies } from '../clipboard/history.js';
import { writeClipboardText, readClipboardText, isClipboardSupported, isClipboardConcealed, readClipboardChangeCount } from '../clipboard/index.js';
import { lookAtClipboard, marksCannotBeRead, type ClipboardHelper } from '../clipboard/hidden.js';

const DEFAULT_DAYS = 7; // not-policy: copied-things policy fallback, seven days
const DEFAULT_MOST = 300; // not-policy: copied-things policy fallback, maximum entries
const DEFAULT_LONGEST_CHARACTERS = 20_000; // not-policy: copied-things policy fallback, maximum characters per entry
const DAY_MS = 24 * 60 * 60 * 1000; // not-policy: milliseconds per day

interface CopiedPolicy { retentionMs: number; maxEntries: number; maxCharacters: number }

function loadCopiedPolicy(): CopiedPolicy {
  const raw = (policyPack ?? {}) as { days?: unknown; most?: unknown; longest_characters?: unknown };
  const days = typeof raw.days === 'number' && Number.isFinite(raw.days) ? Math.max(1, Math.trunc(raw.days)) : DEFAULT_DAYS;
  const most = typeof raw.most === 'number' && Number.isFinite(raw.most) ? Math.max(1, Math.trunc(raw.most)) : DEFAULT_MOST;
  const longest = typeof raw.longest_characters === 'number' && Number.isFinite(raw.longest_characters) ? Math.max(1, Math.trunc(raw.longest_characters)) : DEFAULT_LONGEST_CHARACTERS;
  return { retentionMs: days * DAY_MS, maxEntries: most, maxCharacters: longest };
}

const POLICY = loadCopiedPolicy();
const MAX_CHARACTERS = POLICY.maxCharacters;
const FILE_NAME = 'copied-things.json';
// Where the clipboard is watched today. On Windows one look starts PowerShell and costs about 0.45 s
// of a processor (measured on a real PC, 31 Dec): too much to repeat. Until one helper that stays
// tells when the clipboard changed (COPIED-THINGS-SEE-EVERY-COPY), Windows starts no helper at
// all and the list says «not on this computer yet».
const WATCHED: readonly string[] = ['darwin', 'linux'];

export type CopiedThingKind = 'text' | 'link';
type StoredEntry = { id: string; kind: CopiedThingKind; text: string; when: number; computer: string; pinned: boolean };
// hiddenRule: 1 means the person has answered the hidden-mark notice.
type StoreFile = { version: 1; enabled: boolean; entries: StoredEntry[]; hiddenRule?: 1 };

export interface CopiedThingsEntry extends StoredEntry {}
export interface CopiedThingsSnapshot {
  enabled: boolean; entries: CopiedThingsEntry[]; error?: string;
  /** The marks beside a copy cannot be read on this computer: nothing is kept here. */
  cannotUse?: 'hidden-marks-unreadable' | 'not-on-this-computer-yet';
  /** Entries were kept before hidden marks were honoured; the person has not answered the line yet. */
  notice?: 'hidden-no-longer-kept';
}
export interface CopiedThingsDependencies extends Partial<Pick<ClipboardHistoryDependencies, 'isClipboardSupported' | 'observe' | 'readClipboardText' | 'readClipboardChangeCount'>> {
  writeClipboardText?: (text: string) => Promise<boolean>;
  now?: () => number;
  computer?: string;
  /** Polling interval override for tests/simulations. */
  intervalMs?: number;
  /** Platform clipboard flavor probe; concealed/transient flavors are never ingested. */
  isConcealed?: () => boolean | Promise<boolean>;
  /** The system's own clipboard program and its hidden-mark reader. */
  clipboardHelper?: ClipboardHelper;
  /** Time between two looks. */
  lookEveryMs?: number;
}

const kindOf = (text: string): CopiedThingKind => (/^https?:\/\/\S+$/iu.test(text.trim()) ? 'link' : 'text');
const isStandaloneCode = (text: string): boolean => /^\d{4,8}$/u.test(text.trim());
const looksLikeCredential = (text: string): boolean => /\b(?:password|passwd|passcode|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)\s*[:=]/iu.test(text);
const safeEntry = (text: string): boolean => {
  if (text.length === 0 || text.length > POLICY.maxCharacters || isStandaloneCode(text) || looksLikeCredential(text)) return false;
  return redactSecretText(text) === text;
};

/** Persistent computer clipboard history. The only clipboard reader is the shared history poller. */
export class CopiedThingsService {
  private readonly file: string;
  private readonly writeClipboard: (text: string) => Promise<boolean>;
  private readonly now: () => number;
  private readonly hasCustomNow: boolean;
  private readonly computer: string;
  private readonly isConcealed: () => boolean | Promise<boolean>;
  private state: StoreFile;
  private poller: ClipboardHistory | undefined;
  private lastPollerEntry: { text: string; ts: number } | undefined;
  private storageError: string | undefined;
  private marksUnreadable = false;
  private notWatchedHere = false;

  constructor(root: string, dependencies: CopiedThingsDependencies = {}) {
    this.file = join(root, FILE_NAME);
    this.hasCustomNow = typeof dependencies.now === 'function';
    this.now = dependencies.now ?? Date.now;
    this.computer = dependencies.computer ?? hostname();
    this.isConcealed = dependencies.isConcealed ?? (dependencies.readClipboardText ? () => false : isClipboardConcealed);
    this.writeClipboard = dependencies.writeClipboardText ?? writeClipboardText;
    this.state = this.load();
    if (this.state.enabled) this.start(dependencies);
  }

  private load(): StoreFile {
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<StoreFile>;
      if (parsed.version !== 1 || typeof parsed.enabled !== 'boolean' || !Array.isArray(parsed.entries)) throw new Error('malformed');
      const entries: StoredEntry[] = [];
      for (const entry of parsed.entries) {
        if (!entry || typeof entry.id !== 'string' || typeof entry.text !== 'string' || typeof entry.when !== 'number' ||
          typeof entry.computer !== 'string' || typeof entry.pinned !== 'boolean') continue;
        const kind: CopiedThingKind = entry.kind === 'link' || entry.kind === 'text' ? entry.kind : kindOf(entry.text);
        entries.push({ id: entry.id, kind, text: entry.text, when: entry.when, computer: entry.computer, pinned: entry.pinned });
      }
      return { version: 1, enabled: parsed.enabled, entries, ...(parsed.hiddenRule === 1 || entries.length === 0 ? { hiddenRule: 1 as const } : {}) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, enabled: false, entries: [], hiddenRule: 1 };
      this.storageError = 'history-unavailable';
      return { version: 1, enabled: false, entries: [] };
    }
  }

  private save(): boolean {
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      const temporary = `${this.file}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify(this.state), { mode: 0o600 });
      chmodSync(temporary, 0o600);
      renameSync(temporary, this.file);
      this.storageError = undefined;
      return true;
    } catch {
      this.storageError = 'history-unavailable';
      return false;
    }
  }

  private prune(): void {
    const cutoff = this.now() - POLICY.retentionMs;
    this.state.entries = this.state.entries.filter((entry) => entry.pinned || entry.when >= cutoff).slice(0, POLICY.maxEntries);
  }

  private ingest(): void {
    if (!this.poller || !this.state.enabled) return;
    if (this.isConcealed() === true) return;
    const newest = this.poller.entries[0];
    let dirty = false;
    if (newest && (!this.lastPollerEntry || newest.ts !== this.lastPollerEntry.ts || newest.text !== this.lastPollerEntry.text)) {
      this.lastPollerEntry = newest;
      if (safeEntry(newest.text)) {
        const existing = this.state.entries.findIndex((entry) => entry.text === newest.text);
        const pinned = existing >= 0 ? this.state.entries[existing]!.pinned : false;
        if (existing >= 0) this.state.entries.splice(existing, 1);
        const when = this.hasCustomNow ? this.now() : newest.ts;
        this.state.entries.unshift({ id: randomUUID(), kind: kindOf(newest.text), text: newest.text, when, computer: this.computer, pinned });
        dirty = true;
      }
    }
    const before = this.state.entries.length;
    this.prune();
    dirty ||= before !== this.state.entries.length;
    if (dirty) this.save();
  }

  private start(dependencies: CopiedThingsDependencies): void {
    if (this.poller) return;
    const customReader = Boolean(dependencies.readClipboardText);
    if (!customReader) {
      this.notWatchedHere = !WATCHED.includes(dependencies.clipboardHelper?.platform ?? process.platform);
      if (this.notWatchedHere) return; // no helper is started, nothing of the clipboard is read
    }
    // What lay on the clipboard before this start is the starting point, not a new copy: after a
    // restart a deleted thing that is still on the clipboard does not come back.
    const intervalMs = dependencies.intervalMs ?? dependencies.lookEveryMs;
    this.poller = startClipboardHistory({ active: true, maxEntries: POLICY.maxEntries, maxBytes: POLICY.maxCharacters, firstReadingIsBaseline: !customReader, ...(intervalMs ? { intervalMs } : {}) }, {
      readClipboardText: customReader ? dependencies.readClipboardText! : async () => {
        const seen = await lookAtClipboard(dependencies.clipboardHelper);
        this.marksUnreadable = marksCannotBeRead(seen);
        return seen.state === 'text' ? seen.text : null;
      },
      // Every system is watched through its own helper (src/clipboard/hidden.ts). The older
      // `isClipboardSupported` means «this is a Mac» and left Windows and Linux unwatched without a
      // word. A system whose helper cannot read the marks keeps nothing and says so (cannotUse).
      isClipboardSupported: customReader ? (dependencies.isClipboardSupported ?? isClipboardSupported) : () => true,
      ...(customReader ? { isClipboardConcealed: dependencies.isConcealed ?? (() => false) } : {}),
      ...(dependencies.readClipboardChangeCount ? { readClipboardChangeCount: dependencies.readClipboardChangeCount } : {}),
      ...(dependencies.observe ? { observe: dependencies.observe } : {}),
    });
    this.poller.onChange(() => this.ingest());
  }

  snapshot(): CopiedThingsSnapshot {
    // A read only reads. It never takes the clipboard in again: that brought deleted things back.
    const before = this.state.entries.length;
    this.prune();
    if (before !== this.state.entries.length) this.save();
    return {
      enabled: this.state.enabled, entries: [...this.state.entries].sort((a, b) => b.when - a.when),
      ...(this.storageError ? { error: this.storageError } : {}),
      ...(this.state.enabled && this.notWatchedHere ? { cannotUse: 'not-on-this-computer-yet' as const }
        : this.state.enabled && this.marksUnreadable ? { cannotUse: 'hidden-marks-unreadable' as const } : {}),
      ...(this.state.hiddenRule !== 1 && this.state.entries.length > 0 ? { notice: 'hidden-no-longer-kept' as const } : {}),
    };
  }

  /** The person read the line about hidden marks and keeps the earlier entries. */
  noticeRead(): CopiedThingsSnapshot {
    if (this.state.hiddenRule !== 1) { this.state.hiddenRule = 1; this.save(); }
    return this.snapshot();
  }

  async fromPhone(text: string): Promise<'ok' | 'secret' | 'invalid' | 'clipboard-unavailable' | 'history-unavailable'> {
    if (!text || text.length > MAX_CHARACTERS) return 'invalid';
    if (!safeEntry(text)) return 'secret';
    if (!await this.writeClipboard(text)) return 'clipboard-unavailable';
    const previous = this.state.entries;
    const existing = previous.find((entry) => entry.text === text);
    this.state.entries = [{ id: randomUUID(), kind: kindOf(text), text, when: this.now(), computer: this.computer, pinned: existing?.pinned ?? false }, ...previous.filter((entry) => entry.text !== text)];
    this.prune();
    if (!this.save()) { this.state.entries = previous; return 'history-unavailable'; }
    return 'ok';
  }

  setEnabled(enabled: boolean, clear = false, dependencies: CopiedThingsDependencies = {}): CopiedThingsSnapshot {
    if (enabled) {
      this.state.enabled = true;
      this.save();
      this.start(dependencies);
    } else {
      this.state.enabled = false;
      this.poller?.stop();
      this.poller = undefined;
      this.marksUnreadable = false;
      this.notWatchedHere = false;
      this.lastPollerEntry = undefined;
      if (clear) this.state.entries = [];
      this.save();
    }
    return this.snapshot();
  }

  delete(id?: string): CopiedThingsSnapshot {
    if (id) this.state.entries = this.state.entries.filter((entry) => entry.id !== id);
    else { this.state.entries = []; this.state.hiddenRule = 1; }
    this.save();
    return this.snapshot();
  }

  pin(id: string, pinned: boolean): CopiedThingsSnapshot {
    const entry = this.state.entries.find((row) => row.id === id);
    if (entry) { entry.pinned = pinned; this.save(); }
    return this.snapshot();
  }

  stop(): void { this.poller?.stop(); this.poller = undefined; }
}

export const copiedThingsFileName = FILE_NAME;
