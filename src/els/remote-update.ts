/** Operator-pinned SSH transport for a registered ELS host's existing local catch-up and update-all. */
import { spawn } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { FederatedHost } from './hosts.js';
import { seatOfFolder } from '../seat/seat-identity.js';
import { loadUpdateAllPolicy, type UpdatePane, type UpdateResultRow } from './update-all.js';
import { isOpFaceSeat } from '../seat/director-seat.js';

const SHA = /^[a-f0-9]{40}$/i;
const MAX_OUTPUT = 1024 * 1024;
const marker = 'ELS_UPDATE_ALL_RESULT=';
const beforeMarker = 'ELS_UPDATE_ALL_BEFORE=';
const refusedMarker = 'ELS_UPDATE_ALL_REFUSED=';

function quote(word: string): string { return `'${word.replaceAll("'", "'\\''")}'`; }

/** UPDATE-ALL-REMOTE-ACTOR (12-01 01:49 · #41020 aftermath): the rail ledger refuses an actor-less catch-up, and the SSH child
 *  has no ELANOUS_ACTOR of its own — so the parent names its caller: ELANOUS_ACTOR → ELANOUS_TRACK → «els-update-all:<seat>».
 *  A value the ledger would reject (shape) emits one diagnostic line via `onInvalid` (never echoing raw input) and falls through; never empty. */
const ACTOR_SHAPE = /^[A-Za-z][A-Za-z0-9._:/@-]{0,79}$/u;
export function formatInvalidActorLine(source: string, reason: string, fallback?: string): string {
  return `remote-update actor rejected (${source}): ${reason}${fallback ? ` — fallback ${fallback}` : ''}`;
}
export function remoteUpdateActor(
  env: Readonly<Record<string, string | undefined>>,
  sender: string | null,
  onInvalid?: (line: string) => void,
): string {
  const candidates: readonly (readonly [string, string | undefined])[] = [
    ['ELANOUS_ACTOR', env.ELANOUS_ACTOR],
    ['ELANOUS_TRACK', env.ELANOUS_TRACK],
  ];
  const rejected: string[] = [];
  for (const [source, raw] of candidates) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    if (ACTOR_SHAPE.test(trimmed)) {
      for (const bad of rejected) onInvalid?.(formatInvalidActorLine(bad, 'invalid actor shape', trimmed));
      return trimmed;
    }
    rejected.push(source);
  }
  const seat = sender && /^[A-Z][A-Z0-9_-]{0,63}$/u.test(sender) ? sender : 'unknown';
  const resolved = `els-update-all:${seat}`;
  if (sender && seat === 'unknown') rejected.push('sender');
  for (const bad of rejected) onInvalid?.(formatInvalidActorLine(bad, 'invalid actor shape', resolved));
  return resolved;
}

export function remoteUpdateCommand(
  host: FederatedHost,
  desired: string,
  actor?: string,
  onInvalidActor?: (line: string) => void,
  panes?: readonly UpdatePane[],
): { argv: string[]; script: string } {
  const update = host.update;
  if (!update) throw new Error(`${host.name}: remote SSH update transport not configured`);
  if (!SHA.test(desired)) throw new Error('invalid desired sha');
  const url = new URL(host.baseUrl);
  const targetHost = update.sshTarget.slice(update.sshTarget.indexOf('@') + 1);
  if (!/^[a-z_][a-z0-9_-]*@[A-Za-z0-9._-]+$/i.test(update.sshTarget)
    || url.hostname.toLowerCase() !== targetHost.toLowerCase()) throw new Error(`${host.name}: SSH HostName differs from registered URL host`);
  if (!isAbsolute(update.knownHostsFile) || /[\s%\0]/.test(update.knownHostsFile))
    throw new Error(`${host.name}: one literal pinned known_hosts path required`);
  const file = lstatSync(update.knownHostsFile);
  if (!file.isFile() || (file.mode & 0o022) !== 0) throw new Error(`${host.name}: pinned known_hosts must be a regular, non-writable-by-group file`);
  const bin = update.bin ?? 'eln';
  for (const value of [update.home, update.stateRoot, update.cwd, ...(update.bin ? [update.bin] : [])])
    if (value !== undefined && !isAbsolute(value)) throw new Error(`${host.name}: remote path must be absolute`);
  // The child executes only existing local CLI paths. The parent parses a single tagged JSON result.
  if (actor !== undefined && !ACTOR_SHAPE.test(actor)) {
    onInvalidActor?.(formatInvalidActorLine(`${host.name}:actor`, 'invalid actor shape'));
    throw new Error(`${host.name}: invalid rail actor`);
  }
  // The remote catch-up and update-all both pass the rail ledger door (RAIL-ACTOR-LEDGER): the caller's actor rides along.
  const env = [update.home ? `HOME=${quote(update.home)}` : '', update.stateRoot ? `ELANOUS_STATE_DIR=${quote(update.stateRoot)}` : '', 'COORD_ID=RES-INFRA',
    actor ? `ELANOUS_ACTOR=${quote(actor)}` : ''].filter(Boolean).join(' ');
  const command = `${env ? `env ${env} ` : ''}${quote(bin)}`;
  const testArg = update.stateRoot ? ` --test=${quote(update.stateRoot)}` : '';
  // REMOTE-UPDATE-TRANSPORT (11-30): a registered host follows HQ — it has no rail of its own, so its DESIRED.json is HQ's
  // approved sha. The before-step writes that sha (atomic · `mirrorOf: HQ` · the previous sha kept as `prev`) whatever the
  // file held: absent, an older mirror, or a verbatim copy someone scp'd from HQ (11-30 09:0x — a copy without the mirror
  // mark was read as host-owned and every remote tab stayed old, «SSH/local catch-up failed (2)»).
  const before = `import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'; const dir = process.env.HOME + '/elanous-hq/seat-state/OP/rail'; const path = dir + '/DESIRED.json'; let prev = null; try { prev = JSON.parse(readFileSync(path, 'utf8')).sha ?? null; } catch { prev = null; } if (typeof prev !== 'string' || prev.toLowerCase() !== '${desired.toLowerCase()}') { mkdirSync(dir, { recursive: true }); writeFileSync(path + '.tmp', JSON.stringify({ sha: '${desired.toLowerCase()}', mirrorOf: 'HQ', by: 'els-update-all', at: new Date().toISOString(), prev }) + '\\n'); renameSync(path + '.tmp', path); } const desired = JSON.parse(readFileSync(path, 'utf8')).sha; if (typeof desired !== 'string' || desired.toLowerCase() !== '${desired.toLowerCase()}') { console.error('${refusedMarker}desired-mirror-not-written'); process.exit(2); } const record = JSON.parse(readFileSync(process.env.HOME + '/.local/share/elanous/install.json', 'utf8')); console.log('${beforeMarker}' + JSON.stringify({ commit: record.commit }))`;
  const after = `import { readFileSync } from 'node:fs'; const record = JSON.parse(readFileSync(process.env.HOME + '/.local/share/elanous/install.json', 'utf8')); if (typeof record.commit !== 'string' || record.commit.toLowerCase() !== '${desired.toLowerCase()}') { console.error('${refusedMarker}installed-differs'); process.exit(2); }`;
  const selection = panes ? ` --only-tabs ${quote(JSON.stringify(panes.map(p => p.address.slice(p.address.indexOf(':') + 1))))}` : '';
  const script = `set -eu\n${update.cwd ? `cd ${quote(update.cwd)}\n` : ''}${env ? `env ${env} ` : ''}bun -e ${quote(before)}\n${command}${testArg} self-update --catch-up --seat ${update.catchUpSeat} --json --expected-desired ${quote(desired)}\n${env ? `env ${env} ` : ''}bun -e ${quote(after)}\n${command}${testArg} side update-all --local-only --json --expected-desired ${quote(desired)}${selection}`;
  return { argv: ['-F', '/dev/null', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', `UserKnownHostsFile=${update.knownHostsFile}`,
    '-o', 'GlobalKnownHostsFile=/dev/null', '-o', `HostName=${targetHost}`, '-o', 'ConnectTimeout=10', update.sshTarget, 'sh', '-s'], script };
}

export function remoteProgressLines(host: string, emit: (message: string) => void) {
  const decoder = new StringDecoder('utf8');
  let pending = ''; let discarding = false;
  const flush = (text: string) => {
    for (const char of text) {
      if (char === '\n') {
        if (!discarding) {
          const match = /^ELS_UPDATE_PROGRESS remaining=([0-9]{1,6}) eta=([0-9]{1,6})$/.exec(pending);
          if (match) emit(`[${host}] Remaining seats: ${Number(match[1])} · ${Number(match[2])}s remaining`);
        }
        pending = ''; discarding = false;
      } else if (!discarding) {
        pending += char;
        if (pending.length > 128) { pending = ''; discarding = true; }
      }
    }
  };
  return { write: (chunk: Buffer) => flush(decoder.write(chunk)), end: () => { flush(decoder.end()); } };
}

export type RemoteUpdateTransport = (
  argv: readonly string[],
  script: string,
  onStderr?: (chunk: Buffer) => void,
) => Promise<{ code: number | null; stdout: string; stderr: string }>;

export async function runRemoteUpdate(
  host: FederatedHost,
  panes: readonly UpdatePane[],
  desired: string,
  progress?: (message: string) => void,
  actor?: string,
  options?: {
    readonly transport?: RemoteUpdateTransport;
    /** Tests can substitute the SSH executable, shorten a real wait or advance a virtual clock. */
    readonly timeoutMs?: number;
    readonly sshCommand?: string;
    readonly schedule?: (fire: () => void, ms: number) => ReturnType<typeof setTimeout>;
  },
): Promise<{
  result: UpdateResultRow['result']; detail: string; panes: UpdateResultRow[]; requested?: number;
}> {
  if (!SHA.test(desired)) throw new Error('invalid desired sha');
  // Older or malformed federation responses cannot prove that an OP pane is absent.
  if (panes.some(pane => pane.seat === undefined)) throw new Error(`${host.name}: remote seat identity unavailable`);
  // A seatless remote pane is named by its folder on the remote side (SEAT-IDENTITY-WITHOUT-SEAT-STATE) — a seats/OP folder is OP.
  if (isOpFaceSeat(host.update?.catchUpSeat) || panes.some(pane => isOpFaceSeat(pane.seat) || (!pane.seat && isOpFaceSeat(seatOfFolder(pane.cwd)))))
    throw new Error(`${host.name}: remote OP seat requires its own approved HITL path`);
  const { argv, script } = remoteUpdateCommand(host, desired, actor, progress, panes);
  const lines = progress ? remoteProgressLines(host.name, progress) : undefined;
  const output = options?.transport
    ? await options.transport(argv, script, chunk => lines?.write(chunk)).finally(() => lines?.end())
    : await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      let timedOut = false;
      const child = spawn(options?.sshCommand ?? 'ssh', argv, { stdio: ['pipe', 'pipe', 'pipe'] });
      child.stdin.on('error', reject);
      child.stdin.end(script);
      let stdout = ''; let stderr = ''; let bytes = 0;
      // Bound this seat step only. Closing SSH does not signal the seat process: an unverified
      // migration remains carried, and completed seats already have durable wave receipts.
      const timeoutMs = options?.timeoutMs ?? loadUpdateAllPolicy().remoteSeatTimeoutMs;
      // settle at the deadline itself — a grandchild still holding the pipes must not keep the wave waiting for 'close'
      const timer = (options?.schedule ?? setTimeout)(() => {
        timedOut = true;
        child.kill('SIGKILL');
        // An inherited pipe can keep the node process alive even after the promise rejects.
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
        lines?.end();
        reject(new Error(`${host.name}: remote seat step timed out after ${Math.round(timeoutMs / 1000)}s (update-all.yaml remote_seat_timeout_ms)`));
      }, timeoutMs);
      const append = (chunk: Buffer, channel: 'stdout' | 'stderr') => {
        bytes += chunk.length;
        if (bytes > MAX_OUTPUT) { child.kill('SIGKILL'); return; }
        if (channel === 'stdout') stdout += chunk.toString(); else stderr += chunk.toString();
      };
      child.stdout.on('data', (chunk: Buffer) => append(chunk, 'stdout'));
      child.stderr.on('data', (chunk: Buffer) => { append(chunk, 'stderr'); lines?.write(chunk); });
      child.on('error', reject);
      child.on('close', code => {
        clearTimeout(timer);
        if (timedOut) return;   // already rejected at the deadline
        lines?.end(); resolve({ code, stdout, stderr });
      });
    });
  if (output.code !== 0 && output.code !== 1) throw new Error(`${host.name}: SSH/local catch-up failed (${output.code}); ${remoteRefusal(output.stdout, output.stderr)}`);
  const oldLine = output.stdout.split(/\r?\n/).find(row => row.startsWith(beforeMarker));
  if (!oldLine) throw new Error(`${host.name}: remote installed-build before receipt absent`);
  const old = JSON.parse(oldLine.slice(beforeMarker.length)) as { commit?: unknown };
  if (typeof old.commit !== 'string' || !SHA.test(old.commit)) throw new Error(`${host.name}: invalid remote installed-build before receipt`);
  const line = output.stdout.split(/\r?\n/).find(row => row.startsWith(marker));
  if (!line) throw new Error(`${host.name}: remote update receipt absent`);
  const receipt = JSON.parse(line.slice(marker.length)) as { ok?: unknown; desired?: unknown; installed?: unknown; rows?: unknown; requested?: unknown; reason?: unknown };
  if (receipt.desired !== desired || receipt.installed !== desired || typeof receipt.ok !== 'boolean' || receipt.ok !== (output.code === 0) || !Array.isArray(receipt.rows))
    throw new Error(`${host.name}: remote desired/install/result mismatch`);
  const translated = translateRemoteRows(host.name, panes, receipt.rows as UpdateResultRow[]);
  const result = translated.some(row => row.result === 'failed') ? 'failed' : translated.some(row => row.result === 'waiting') ? 'waiting' : receipt.ok || (!panes.length && receipt.reason === 'no-tabs') ? 'updated' : 'failed';
  const requested = typeof receipt.requested === 'number' && Number.isSafeInteger(receipt.requested) && receipt.requested >= 0 && receipt.requested <= translated.length ? receipt.requested : undefined;
  return { result, detail: `${old.commit.slice(0, 12)}→${desired.slice(0, 12)}; SSH pinned`, panes: translated, ...(requested === undefined ? {} : { requested }) };
}

/** The step that refused, from fixed-shape lines only: the before/after steps' tagged code, else the catch-up's JSON `reason`
 *  (its exitCode 2 refusals). Anything else stays omitted — arbitrary remote output is never echoed. */
export function remoteRefusal(stdout: string, stderr: string): string {
  const tagged = stderr.split(/\r?\n/).find(row => row.startsWith(refusedMarker))?.slice(refusedMarker.length);
  if (tagged && /^[a-z-]{1,40}$/.test(tagged)) return `refused: ${tagged}`;
  for (const row of stdout.split(/\r?\n/)) {
    if (!row.startsWith('{"exitCode":')) continue;
    try {
      const r = JSON.parse(row) as { exitCode?: unknown; reason?: unknown };
      if (typeof r.reason === 'string' && r.exitCode !== 0) return `catch-up: ${r.reason.replace(/[^\x20-\x7e]/g, ' ').slice(0, 160)}`;
    } catch { /* not the catch-up line */ }
  }
  return 'remote output omitted';
}

export function translateRemoteRows(host: string, panes: readonly UpdatePane[], localRows: readonly UpdateResultRow[]): UpdateResultRow[] {
  const wanted = new Map(panes.map(pane => [pane.address.slice(pane.address.indexOf(':') + 1), pane]));
  const translated: UpdateResultRow[] = [];
  for (const row of localRows) {
    if (!row || typeof row.tab !== 'string' || !['updated', 'skipped', 'waiting', 'failed'].includes(row.result) || typeof row.detail !== 'string'
      || (row.runtime !== undefined && typeof row.runtime !== 'string'))
      throw new Error(`${host}: invalid remote pane receipt`);
    const suffix = row.tab.slice(row.tab.indexOf(':') + 1);
    const pane = wanted.get(suffix);
    // REMOTE-UPDATE-TRANSPORT (11-30): a pane listed without a seat may come back named by its own folder (the remote child
    // registers a TUI that booted without a seat identity) — that name only, never another seat.
    if (!pane || (row.seat !== (pane.seat ?? '') && (pane.seat || !row.seat || row.seat !== seatOfFolder(pane.cwd))))
      throw new Error(`${host}: unexpected remote pane or seat ${row.tab}`);
    wanted.delete(suffix);
    translated.push({ tab: pane.address, seat: pane.seat || row.seat, result: row.result, detail: row.detail, ...(row.runtime === undefined ? {} : { runtime: row.runtime }) });
  }
  if (wanted.size) throw new Error(`${host}: remote pane receipt incomplete`);
  return translated;
}
