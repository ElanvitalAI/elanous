/**
 * PHONE-SHELL-KEPT — the shell of a phone lives in a process of its own, so it goes on when Elanous starts again.
 *
 * One shell for each phone. Its name comes from the device that the service read off the phone's key, never from what a client
 * says, so no other phone and no browser can ask for it. The process is els's pane holder in a folder of its own (owner only,
 * a local socket, no network); els itself never looks there. What was printed stays in that process's memory. The shell ends when
 * its tab is closed on the phone, when the phone's key ends, or with the computer.
 */
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, readdirSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { join } from 'node:path';
import policy from '../../graphs/policies/phone-keys.yaml';
import output from '../../graphs/policies/terminal-output.yaml';
import { buildPtyEnv } from '../agent/identity-env.js';
import { listPhones } from '../auth/phone-keys.js';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { debug } from '../debug/log.js';
import { holderMetaPath, holdersDir, holderSocketPath, loadHolderMeta, reapHolderResidue, spawnHolderDetached, type HolderMessage } from '../els/holder.js';
import { createLineDecoder } from '../els/wire.js';
import { requirePosixShell } from '../platform/default-shell.js';
import { defaultShellArgsFor, type PreviewRegistryDeps } from '../preview/terminal.js';
import type { PtyEvent, PtyHandle } from '../pty-shell/registry.js';
import type { ShellBefore } from './preview-tap-registry.js';

export interface PhoneOfLine { id: string; device?: string }
type Kept = Extract<HolderMessage, { type: 'kept' }>;

const root = (): string => join(elanousStateRoot(), 'phone-shells');
export const phoneShellName = (phone: PhoneOfLine): string => `ph-${createHash('sha256').update(phone.device ?? phone.id).digest('hex').slice(0, 16)}`;

/** Which phone's tab a terminal is. Asked before anything is done with a terminal by its id. */
const owners = new Map<string, string>();
/** The connection that used a phone's shell last. */
const lastUse = new Map<string, object>();
/** Since when that connection uses it, on the clock that does not jump. */
const usedSince = new Map<string, number>();
/** May this connection use that terminal? A phone's kept shell answers to that phone only. */
export function mayUseTerminal(terminalId: unknown, connection: object, phone?: PhoneOfLine): boolean {
  const owner = typeof terminalId === 'string' ? owners.get(terminalId) : undefined;
  if (owner === undefined) return true;
  if (!phone || owner !== phoneShellName(phone)) return false;
  if (lastUse.get(owner) !== connection) {
    usedSince.set(owner, performance.now());
    debug.log('webterm.phone-shell', 'back', { name: owner, terminalId }); // over a new line, to the shell this service holds already
  }
  lastUse.set(owner, connection);
  return true;
}

/** One line to a keeper. Output that comes before somebody listens waits here. */
class KeptLine {
  private listener: ((event: PtyEvent) => void) | undefined;
  private early = '';
  private over = false;
  alive = true;

  constructor(readonly name: string, readonly terminalId: string, private readonly socket: Socket, readonly kept: Kept) {}

  /** From the keeper's socket. */
  heard(message: HolderMessage): void {
    if (message.type === 'output') {
      if (this.listener) this.listener({ type: 'output', id: this.name, chunk: message.chunk }); else this.early += message.chunk;
    } else if (message.type === 'exit') this.ended(message.exitCode);
  }

  ended(exitCode: number | null): void {
    if (this.over) return;
    this.over = true;
    this.alive = false;
    if (lines.get(this.name) === this) lines.delete(this.name);
    if (owners.get(this.terminalId) === this.name) owners.delete(this.terminalId);
    this.socket.destroy();
    this.listener?.({ type: 'exit', id: this.name, exitCode });
  }

  private tell(request: object): void { if (!this.socket.destroyed) this.socket.write(`${JSON.stringify(request)}\n`); }

  /** Everything up to now. The caller listens in the same step, so nothing falls between. */
  before(): ShellBefore {
    const text = this.kept.text + this.early, at = this.kept.at + this.early.length;
    this.early = '';
    return { shell: this.kept.name, at, before: this.kept.before, text, typed: this.kept.typed, noteTyped: (writer, n) => this.tell({ op: 'typed', writer, n }) };
  }

  /** What PreviewTerminal needs of a shell. */
  deps(): PreviewRegistryDeps {
    const line = this;
    const handle = {
      id: this.name, pid: this.kept.pid,
      canWrite: () => line.alive,
      write: (bytes: string) => line.tell({ op: 'input', bytes }),
      resize: (cols: number, rows: number) => line.tell({ op: 'resize', cols, rows }),
      kill: () => line.tell({ op: 'end' }),
    };
    return {
      startPty: () => handle as unknown as PtyHandle,
      onPtyEvent: (cb) => { line.listener = cb; return () => { line.listener = undefined; }; },
      unregisterPty: () => true,
    };
  }
}

const lines = new Map<string, KeptLine>();
const asking = new Map<string, Promise<void>>();

/** 'none' = nobody listens there. A keeper that is only slow is never taken for a dead one. */
function lineTo(name: string, terminalId: string, waitMs: number): Promise<KeptLine | 'none' | 'silent'> {
  return new Promise((resolve) => {
    const socket = createConnection(holderSocketPath(root(), name));
    let line: KeptLine | undefined;
    const give = (answer: 'none' | 'silent'): void => { clearTimeout(timer); socket.destroy(); resolve(answer); };
    const timer = setTimeout(() => give('silent'), waitMs); // wait-reason: a bound; a keeper on a busy computer may take seconds
    const decoder = createLineDecoder((text) => {
      let message: HolderMessage;
      try { message = JSON.parse(text) as HolderMessage; } catch { return; }
      if (line) { line.heard(message); return; }
      if (message.type !== 'kept' || message.paneId !== name) return;
      if (!message.alive) { give('none'); return; }
      clearTimeout(timer);
      line = new KeptLine(name, terminalId, socket, message);
      resolve(line);
    });
    socket.on('connect', () => socket.write('{"op":"follow"}\n'));
    socket.on('data', (chunk: Buffer) => decoder.push(chunk));
    socket.on('error', (error: NodeJS.ErrnoException) => { if (!line) give(error.code === 'ENOENT' || error.code === 'ECONNREFUSED' ? 'none' : 'silent'); });
    socket.on('close', () => { if (line) line.ended(null); else give('none'); });
  });
}

export interface PhoneShellAsk { terminalId: string; cwd: string; cols: number; rows: number; shell?: string; connection: object; /** The shell this tab has read. */ read?: string }

/**
 * Is the kept shell the one for this tab? A tab that has read it says so. The app gives its tabs new ids each time it starts, so
 * a tab that has read nothing gets it too, but for a second tab beside the first one on the same connection. An app that was
 * installed again has a new key on the same device (`title`).
 */
const isFor = (meta: { title: string; generationNonce?: string }, phone: PhoneOfLine, ask: PhoneShellAsk): boolean =>
  ask.read === meta.generationNonce || meta.title !== phone.id || (ask.read === undefined && lastUse.get(phoneShellName(phone)) !== ask.connection);

async function find(phone: PhoneOfLine, ask: PhoneShellAsk): Promise<KeptLine | null> {
  const name = phoneShellName(phone), until = Date.now() + policy.shell_wait_ms;
  const meta = loadHolderMeta(holderMetaPath(root(), name));
  if (meta) {
    if (!isFor(meta, phone, ask)) return null; // this tab gets a usual shell
    const found = await lineTo(name, ask.terminalId, policy.shell_wait_ms);
    if (found === 'silent') return null;
    if (found !== 'none') return found;
    reapHolderResidue(root(), name, { keepSnapshot: false, killPtyIfReal: true });
  }
  mkdirSync(root(), { recursive: true, mode: 0o700 });
  chmodSync(root(), 0o700);
  const shell = ask.shell ?? requirePosixShell('/bin/bash');
  const env = buildPtyEnv({ TERM: 'xterm-256color', COLORTERM: 'truecolor' }, process.env,
    { unset: ['ELANOUS_ELS_WS', 'ELANOUS_ELS_PANE', 'ELANOUS_ELS_SOCKET', 'ELANOUS_ELS_PANE_TOKEN', 'ELANOUS_ELS_OWNER_TOKEN'] });
  env.CLAUDE_CODE_NO_FLICKER ??= '1'; // as in the usual shell (src/preview/terminal.ts)
  spawnHolderDetached({ stateRoot: root(), paneId: name, title: phone.id, cwd: ask.cwd, cols: ask.cols, rows: ask.rows, contractEnv: env,
    command: [shell, ...defaultShellArgsFor(shell)], generationNonce: randomUUID(), exitGraceMs: 500, keepOutput: output.missed_kb * 512 }); // not-policy: the end is told, then it is gone; at most `missed_kb`
  while (Date.now() < until) {
    const made = await lineTo(name, ask.terminalId, Math.max(1, until - Date.now()));
    if (made !== 'none') return made === 'silent' ? null : made;
    await Bun.sleep(50); // wait-reason: the keeper is starting; its socket appears within a second
  }
  return null;
}

/**
 * Joins the shell of this tab of this phone, or starts it, and hands it to `take` in the same step. When `take` is not called,
 * the tab has its shell already or gets a usual one.
 */
export async function phoneShell(phone: PhoneOfLine, ask: PhoneShellAsk, take: (line: KeptLine) => void): Promise<void> {
  if (process.platform === 'win32') return;
  const name = phoneShellName(phone);
  const before = asking.get(name);
  if (before) { await before; return phoneShell(phone, ask, take); }
  const run = (async () => {
    const old = lines.get(name);
    if (old?.terminalId === ask.terminalId) return; // it is there already: the caller finds its terminal
    const line = await find(phone, ask);
    if (!line) return;
    old?.ended(null);
    lines.set(name, line);
    owners.set(ask.terminalId, name);
    lastUse.set(name, ask.connection);
    usedSince.set(name, performance.now());
    debug.log('webterm.phone-shell', 'joined', { name, terminalId: ask.terminalId, at: line.kept.at });
    take(line);
  })().catch((error: unknown) => { debug.log('webterm.phone-shell', 'no-keeper', { name, error: String(error) }); })
    .finally(() => { asking.delete(name); });
  asking.set(name, run);
  return run;
}

/** How a line ended, in one word. The numbers are those of WebSocket. */
function endedHow(ended: { code?: number; silent?: boolean } | undefined): string {
  if (ended?.silent) return 'silent'; // nothing was heard for long, so it was given up here
  switch (ended?.code) {
    case 1000: case 1001: case 1005: return 'closed'; // the app said goodbye
    case 1006: return 'lost'; // no goodbye: the network, or iOS ended the app
    case 1008: return 'key-ended';
    case 1013: return 'too-far-behind';
    default: return 'other';
  }
}

/** A phone's connection is over. When it was the one that used the phone's kept shell last, that is written down; the shell goes on. */
export function phoneLeft(phone: PhoneOfLine, connection: object, ended?: { code?: number; silent?: boolean }): void {
  const name = phoneShellName(phone), line = lines.get(name), since = usedSince.get(name);
  if (!line?.alive || lastUse.get(name) !== connection || since === undefined) return;
  usedSince.delete(name); // told once
  debug.log('webterm.phone-shell', 'left', { name, terminalId: line.terminalId, how: endedHow(ended), ...(ended?.code === undefined ? {} : { code: ended.code }), seconds: Math.round((performance.now() - since) / 1000) });
}

/** Ends the shells whose phone has no key any more. A list that cannot be read ends nothing. */
export async function endShellsWithoutPhone(where: { dir?: string } = {}): Promise<number> {
  let files: string[];
  try { files = readdirSync(holdersDir(root())); } catch { return 0; }
  const phones = new Set(listPhones(where).map(phoneShellName));
  const gone = new Set(files.map((file) => /^(ph-[0-9a-f]{16})\.(?:json|sock)$/u.exec(file)?.[1]).filter((name): name is string => !!name && !phones.has(name)));
  for (const name of gone) {
    const line = await lineTo(name, '', policy.shell_wait_ms);
    if (line === 'silent') continue;
    if (line === 'none') { reapHolderResidue(root(), name, { keepSnapshot: false, killPtyIfReal: true }); continue; }
    const over = new Promise<void>((resolve) => { line.deps().onPtyEvent((event) => { if (event.type === 'exit') resolve(); }); });
    line.deps().startPty({ cmd: '' }).kill();
    await Promise.race([over, Bun.sleep(policy.shell_wait_ms)]); // wait-reason: a shell that ignores the hang-up is forced after two seconds
  }
  if (gone.size) debug.log('webterm.phone-shell', 'ended', { count: gone.size });
  return gone.size;
}
