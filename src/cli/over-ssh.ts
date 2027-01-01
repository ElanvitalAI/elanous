/** One command line on another computer of the person, by a name their ssh settings already have. No new key, port or permission. */
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';

/** A name from ~/.ssh/config, never an option or a piece of shell. */
export const isComputerName = (name: string): boolean => /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/u.test(name);
export const shellWord = (word: string): string => `'${word.replace(/'/gu, `'\\''`)}'`;
/** The login shell knows where the person's programs are; a plain ssh command does not. */
export const inLoginShell = (line: string): string => `exec "$SHELL" -lc ${shellWord(line)}`;

export interface OverSsh { readonly code: number; readonly stdout: string; readonly stderr: string }

/** `keep` collects what is said there; without it the words go straight to this terminal. */
export function overSsh(computer: string, line: string, options: { readonly input?: string; readonly keep?: boolean; readonly limitMs?: number } = {}): Promise<OverSsh> {
  return new Promise((done) => {
    const said = options.keep ? 'pipe' : 'inherit';
    const child = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '--', computer, inLoginShell(line)],
      { stdio: [options.input === undefined ? 'ignore' : 'pipe', said, said], ...(options.limitMs ? { timeout: options.limitMs } : {}) });
    const out: Buffer[] = [], err: Buffer[] = [];
    child.stdout?.on('data', (part: Buffer) => out.push(part));
    child.stderr?.on('data', (part: Buffer) => err.push(part));
    child.once('error', (error) => done({ code: 1, stdout: '', stderr: error.message }));
    child.once('close', (code) => done({ code: code ?? 1, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }));
    child.stdin?.end(options.input);
  });
}

/** The same line, kept open: both sides speak until one of them ends it. */
export const talkOverSsh = (computer: string, line: string, limitMs: number): ChildProcessByStdio<Writable, Readable, Readable> =>
  spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '--', computer, inLoginShell(line)], { stdio: ['pipe', 'pipe', 'pipe'], timeout: limitMs });
