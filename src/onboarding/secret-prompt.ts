import { beginSecretEntry, type SecretEntryPort } from '../security/vault-sidechannel.js';
import { closeSync, createReadStream, createWriteStream, openSync } from 'node:fs';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

const CONFIRM_FD_ENV = 'ELANOUS_SECRET_CONFIRM_FD';

async function confirmFromStream(confirmIn: Readable, confirmOut: Writable | undefined, warning: string, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) { confirmIn.destroy(); return false; }
  const confirmation = createInterface({ input: confirmIn, crlfDelay: Infinity });
  let settled = false;
  return await new Promise<boolean>((resolve) => {
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      confirmation.close();
      confirmIn.destroy();
      resolve(ok);
    };
    const onAbort = () => finish(false);
    signal.addEventListener('abort', onAbort, { once: true });
    confirmation.once('line', (answer) => finish(answer.trim() === 'yes'));
    confirmation.once('close', () => finish(false));
    confirmIn.once('error', () => finish(false));
    if (confirmOut) confirmOut.write(`${warning} [yes/No] `);
  });
}

async function confirmNonInteractive(input: Readable, output: Writable, warning: string, signal: AbortSignal): Promise<boolean> {
  const confirmFdRaw = process.env[CONFIRM_FD_ENV];
  if (confirmFdRaw !== undefined) {
    const fd = /^[0-9]+$/.test(confirmFdRaw) ? Number(confirmFdRaw) : Number.NaN;
    if (!Number.isSafeInteger(fd) || fd < 3) return false;
    return await confirmFromStream(createReadStream('', { fd, autoClose: true }), output, warning, signal);
  }
  if (input === process.stdin && process.platform !== 'win32') {
    let ttyFd: number | undefined;
    try {
      ttyFd = openSync('/dev/tty', 'r+');
      const ttyIn = createReadStream('', { fd: ttyFd, autoClose: false });
      const ttyOut = createWriteStream('', { fd: ttyFd, autoClose: false });
      try { return await confirmFromStream(ttyIn, ttyOut, warning, signal); }
      finally { ttyOut.destroy(); }
    } catch { return false; }
    finally { if (ttyFd !== undefined) try { closeSync(ttyFd); } catch { /* ignore */ } }
  }
  return false;
}

/** Hidden one-line secret input, or a hidden multi-line .env paste terminated by a blank line. */
export function createSecretPrompt(input: Readable = process.stdin, output: Writable = process.stdout, port?: SecretEntryPort,
  readHandle = async (id: string) => (await import('../nexus/config/secrets/index.js')).getSecretAsync(id)) {
  return async (message: string, vaultHandle?: string): Promise<string | undefined> => {
    const endSecret = await beginSecretEntry(port ?? { confirm: async (warning, signal) => {
      if (input !== process.stdin || !process.stdin.isTTY) {
        return await confirmNonInteractive(input, output, warning, signal);
      }
      const confirmation = createInterface({ input, output });
      signal.addEventListener('abort', () => confirmation.close(), { once: true });
      try { return await new Promise<boolean>(resolve => {
        confirmation.on('close', () => resolve(false));
        confirmation.question(warning + ' [yes/No] ', answer => resolve(answer === 'yes'));
      }); }
      finally { confirmation.close(); }
    } });
    try {
      if (vaultHandle) return (await readHandle(vaultHandle)) ?? undefined;
      const rl = createInterface({ input, output });
      const writable = rl as unknown as { _writeToOutput?: (value: string) => void };
      const original = writable._writeToOutput;
      output.write(message);
      writable._writeToOutput = () => {};
      try {
        if (!message.includes('.env')) {
          const value = await new Promise<string>((resolve) => rl.question('', resolve));
          return value.startsWith('vault:') ? (await readHandle(value.slice(6))) ?? undefined : value;
        }
        return await new Promise<string | undefined>((resolve) => {
          const lines: string[] = [];
          let settled = false;
          const finish = (value: string | undefined) => {
            if (settled) return;
            settled = true;
            resolve(value);
          };
          rl.on('line', (line) => {
            if (line.length === 0) {
              finish(lines.length > 0 ? lines.join('\n') : undefined);
              return;
            }
            lines.push(line);
          });
          rl.on('close', () => finish(lines.length > 0 ? lines.join('\n') : undefined));
        });
      } finally {
        writable._writeToOutput = original;
        rl.close();
        output.write('\n');
      }
    } catch { throw new Error('Secret prompt unavailable. Retry after checking capture and vault access.'); }
    finally { endSecret(); }
  };
}
