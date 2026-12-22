// Durable tool-loop boundaries. Callers own an exclusive, dedicated Git checkout;
// transfer the checkpoint directory only after the old host has been fenced.
import { Database } from 'bun:sqlite';
import { execFileSync } from 'node:child_process';
import { closeSync, fsyncSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { nexusRootDir } from '../nexus/paths.js';
import { debug } from '../debug/log.js';
import type { AgentTask } from './types.js';

export interface CheckpointReceipt { checkpointId: string; doneSteps: number; resumeCount: number; lostMinutes: number }
interface Snapshot {
  version: 1; plan: string; definition: string; base: string; patch: string;
  done: string[]; conversation: string; attemptAt?: number; result?: string; receipt: CheckpointReceipt;
}
export class AgentCheckpoint {
  private lock: Database;
  private state!: Snapshot;
  private readonly dir: string;
  private readonly file: string;
  private readonly maxBytes: number;
  private readonly summaryChars: number;
  constructor(private task: AgentTask, id: string, private cwd: string, continueCompleted = false) {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('Invalid checkpoint ID');
    const policy = parse(readFileSync(new URL('../../graphs/policies/subagent-checkpoint.yaml', import.meta.url), 'utf8'));
    const clamp = (v: unknown, lo: number, hi: number) => {
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error('Invalid checkpoint policy');
      return Math.max(lo, Math.min(hi, Math.floor(v)));
    };
    this.maxBytes = clamp(policy.max_bytes, 1024, 64 * 1024 * 1024);
    this.summaryChars = clamp(policy.summary_chars, 256, 32768);
    this.dir = join(nexusRootDir(), 'agent-checkpoints', id);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.file = join(this.dir, 'checkpoint.json');
    this.lock = new Database(join(this.dir, 'owner.sqlite'));
    try {
      // OS releases this lock on process death; never steal a live writer's checkout.
      this.lock.exec('BEGIN EXCLUSIVE');
      // Compare real paths: git reports the resolved top level (macOS /var → /private/var symlink).
      if (realpathSync(resolve(this.git(['rev-parse', '--show-toplevel']).trim())) !== realpathSync(resolve(cwd))) throw new Error('Checkpoint requires repository-root cwd');
      const base = this.git(['rev-parse', 'HEAD']).trim();
      if (existsSync(this.file)) {
        const bytes = readFileSync(this.file);
        if (bytes.length > this.maxBytes) throw new Error('Checkpoint exceeds policy size');
        const saved = JSON.parse(bytes.toString()) as Snapshot;
        if (saved.version !== 1 || saved.plan !== task.prompt || saved.definition !== JSON.stringify(task.definition)
          || saved.base !== base || !Array.isArray(saved.done) || !saved.done.every(s => typeof s === 'string')
          || (saved.result !== undefined && typeof saved.result !== 'string')
          || typeof saved.patch !== 'string' || typeof saved.conversation !== 'string'
          || saved.receipt?.checkpointId !== id || saved.receipt.doneSteps !== saved.done.length
          || !Number.isSafeInteger(saved.receipt.resumeCount) || saved.receipt.resumeCount < 0
          || !Number.isFinite(saved.receipt.lostMinutes) || saved.receipt.lostMinutes < 0
          || (saved.attemptAt !== undefined && !Number.isFinite(saved.attemptAt))) throw new Error('Checkpoint identity, base or schema mismatch');
        const current = this.patch();
        if (current !== saved.patch) {
          if (current) throw new Error('Checkpoint workspace conflict: use a clean checkout at the saved base');
          const patchFile = join(this.dir, 'restore.patch');
          try {
            writeFileSync(patchFile, saved.patch, { mode: 0o600 });
            if (saved.patch) { this.git(['apply', '--check', patchFile]); this.git(['apply', patchFile]); }
          } finally { rmSync(patchFile, { force: true }); }
        }
        this.state = saved;
        saved.receipt.resumeCount++;
        // Conservative exposure since the unfinished attempt started; includes outage time.
        if (saved.attemptAt !== undefined) saved.receipt.lostMinutes += Math.max(0, Date.now() - saved.attemptAt) / 60000;
        delete saved.attemptAt;
        if (continueCompleted) delete saved.result;
        task.messages.push({ role: 'user', content: `Resume at step ${saved.done.length + 1}. Completed steps (do not repeat):\n${saved.conversation}` });
        this.save();
        debug.log('agent.checkpoint', 'resumed', saved.receipt);
      } else {
        this.state = { version: 1, plan: task.prompt, definition: JSON.stringify(task.definition), base, patch: this.patch(),
          done: [], conversation: '', receipt: { checkpointId: id, doneSteps: 0, resumeCount: 0, lostMinutes: 0 } };
        this.save();
      }
      task.checkpointReceipt = { ...this.state.receipt };
    } catch (error) { this.close(); throw error; }
  }
  private git(args: string[], env = process.env): string {
    const cleanEnv = { ...env };
    delete cleanEnv.GIT_DIR; delete cleanEnv.GIT_WORK_TREE; delete cleanEnv.GIT_COMMON_DIR;
    if (env === process.env) delete cleanEnv.GIT_INDEX_FILE;
    return execFileSync('git', args, { cwd: this.cwd, env: cleanEnv, encoding: 'utf8', maxBuffer: this.maxBytes, stdio: ['ignore', 'pipe', 'pipe'] });
  }
  private patch(): string {
    const scratch = mkdtempSync(join(tmpdir(), 'agent-checkpoint-'));
    try {
      const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index') };
      this.git(['read-tree', 'HEAD'], env);
      this.git(['add', '-A', '--', '.'], env);
      return this.git(['diff', '--cached', '--binary', '--no-ext-diff', '--no-textconv', 'HEAD', '--'], env);
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  }
  private save(): void {
    const bytes = JSON.stringify(this.state);
    if (Buffer.byteLength(bytes) > this.maxBytes) throw new Error('Checkpoint exceeds policy size');
    const temp = join(this.dir, 'checkpoint.tmp');
    try {
      writeFileSync(temp, bytes, { mode: 0o600 });
      const fd = openSync(temp, 'r');
      try { fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(temp, this.file);
      const dir = openSync(this.dir, 'r');
      try { fsyncSync(dir); } finally { closeSync(dir); }
    } finally { rmSync(temp, { force: true }); }
  }
  get result(): string | undefined { return this.state.result; }
  finish(text: string): void { this.state.result = text; this.save(); }
  async step(run: () => Promise<string>, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    this.state.attemptAt = Date.now();
    this.save();
    const text = await run();
    signal.throwIfAborted();
    if (this.git(['rev-parse', 'HEAD']).trim() !== this.state.base) throw new Error('Checkpoint base changed during step; recover in a clean checkout');
    this.state.patch = this.patch();
    this.state.done.push(text.slice(-this.summaryChars));
    this.state.conversation = this.state.done.map((s, i) => `${i + 1}. ${s}`).join('\n');
    this.state.receipt.doneSteps = this.state.done.length;
    delete this.state.attemptAt;
    this.save();
    this.task.checkpointReceipt = { ...this.state.receipt };
    debug.log('agent.checkpoint', 'saved', this.state.receipt);
    return text;
  }
  close(): void { this.lock.close(); }
}
