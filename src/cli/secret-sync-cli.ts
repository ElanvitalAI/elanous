/** `eln secret sync | choose | history | restore` — the member vault, key by key. No answer holds a value; a state a person can act on is exit 0. */
import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { Command } from 'commander';
import vaultSyncPolicy from '../../graphs/policies/vault-sync.yaml';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import type { SecretHistoryAnswer, SecretSyncAnswer, VaultDoorError } from '../members/vault-items.js';
import { memberBaseUrl } from './secret-backup-cli.js';
import { memberVaultSyncContext, type SecretBackupDeps, type SecretBackupOptions } from './secret-backup-service.js';
import { isMemberSyncId, withoutOpenSignUps } from './secret-sync-names.js';
import { createSecretSyncService, NOT_STARTED, type SecretSyncService, type SecretSyncWire } from './secret-sync-service.js';

export interface SecretSyncCliDeps extends SecretBackupDeps {
  readonly listSecrets: () => Promise<string[]>; readonly getSecret: (id: string) => Promise<string | undefined>;
  readonly setSecret: (id: string, value: string) => Promise<unknown>; readonly removeSecret: (id: string) => Promise<unknown>;
  readonly initializeBackend?: () => void;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly log: (line: string) => void; readonly setExitCode: (code: number) => void;
  /** Where the sign-in may come from, and what ends a watch when it closes. */
  readonly stdin?: NodeJS.ReadableStream;
  /** Test-universe override of the quarter of an hour. */
  readonly watchIntervalMs?: number;
}
export interface SecretSyncCliOptions {
  readonly url?: string; readonly sessionFile?: string; readonly sessionStdin?: boolean; readonly identityFile?: string;
  readonly json?: boolean; readonly watch?: boolean; readonly owner?: string; readonly org?: string;
}
const policy = vaultSyncPolicy as unknown as { readonly watch_interval_ms: number; readonly watch_retry_ms: number };
const nothing = { sent: 0, received: 0, removed: 0, changed: [], ask: [], refused: [], restored: null };

export function vaultSyncOptions(command: Command): Command {
  return command.option('--url <url>', 'Member API origin').option('--session-file <path>', 'Private member session file')
    .option('--session-stdin', 'Read the member session from the first line of standard input').option('--identity-file <path>', 'Private recovery and sender identity file')
    .option('--json', 'Print the exact structured answer').option('--owner <kind>', 'Whose vault this is: personal or company').option('--org <slug>', 'Company slug when required');
}

/** The first line of standard input; the stream stays open, because its end is what ends a watch. */
async function firstLine(stream: NodeJS.ReadableStream): Promise<string> {
  let text = '';
  return new Promise((resolve, reject) => {
    const done = () => { stream.off('data', data); stream.off('end', done); stream.off('error', reject); resolve(text.split('\n')[0]!.trim()); };
    const data = (chunk: Buffer | string) => { text += String(chunk); if (text.includes('\n') || text.length > 4096) done(); };
    stream.on('data', data); stream.once('end', done); stream.once('error', reject);
  });
}

async function serviceOf(value: SecretSyncCliOptions, deps: SecretSyncCliDeps, signal?: AbortSignal): Promise<SecretSyncService | null> {
  const root = join(deps.stateDir ?? elanousStateRoot(), 'secret-backup');
  if (value.sessionStdin && value.sessionFile) throw new Error('BACKUP_SESSION_INVALID');
  if (value.owner !== undefined && value.owner !== 'personal' && value.owner !== 'company') throw new Error('BACKUP_OWNER_INVALID');
  const options: SecretBackupOptions = { baseUrl: memberBaseUrl(value, deps.environment ?? process.env), identityFile: value.identityFile ?? join(root, 'identity.json'),
    ...(value.sessionStdin ? { session: await firstLine(deps.stdin ?? process.stdin) } : { sessionFile: value.sessionFile ?? join(root, 'member.session') }),
    ...(value.owner ? { claim: { kind: value.owner, ...(value.org ? { org: value.org } : {}) } } : {}) };
  if (!existsSync(options.identityFile)) return null; // the backup was never turned on here
  if (options.sessionFile && !existsSync(options.sessionFile)) throw new Error('BACKUP_SESSION_INVALID');
  deps.initializeBackend?.();
  const context = await memberVaultSyncContext(options, deps);
  if (!context) return null;
  const ask = async (door: string, body: unknown, key?: string): Promise<object> => {
    const answer = await context.call(`/v1/members/vault/${context.card.vault}/${door}`, { method: 'POST', headers: { 'content-type': 'application/json', ...context.mark, ...(key ? { 'idempotency-key': key } : {}) },
      body: JSON.stringify(body), ...(signal ? { signal } : {}) }, context.card.vault, context.key, door === 'wait');
    if (answer.ok && answer.value && typeof answer.value === 'object') return answer.value;
    const said = answer.value && typeof answer.value === 'object' ? answer.value as Partial<VaultDoorError> : {};
    return { ...said, error: typeof said.error === 'string' ? said.error : `vault-http-${answer.status}` };
  };
  const door = Object.fromEntries(['pull', 'write', 'other', 'choose', 'set', 'history', 'wait', 'moved'].map(name => [name, (body: unknown, key?: string) => ask(name, body, key)])) as unknown as SecretSyncWire;
  return createSecretSyncService({ computer: { id: 'here', name: hostname().replace(/\.local$/, '') || 'computer' }, card: context.card, identityFile: options.identityFile, door, envelope: context.envelope, ...(deps.now ? { now: deps.now } : {}), ...(deps.fsyncIdentity ? { fsync: deps.fsyncIdentity } : {}),
    local: { list: async () => withoutOpenSignUps(await deps.listSecrets()).filter(isMemberSyncId), get: deps.getSecret, set: async (id, secret) => { await deps.setSecret(id, secret); }, remove: async id => { await deps.removeSecret(id); } } });
}

/** Why there is no service: the words of the backup, as a state. */
function without(error: unknown, value: SecretSyncCliOptions, deps: SecretSyncCliDeps): { state: SecretSyncAnswer['state']; reason: string } {
  const reason = error instanceof Error && /^[A-Z][A-Za-z0-9_:-]{1,80}$/.test(error.message) ? error.message : 'failed';
  const started = existsSync(`${value.identityFile ?? join(deps.stateDir ?? elanousStateRoot(), 'secret-backup', 'identity.json')}.vault-sync`);
  return { state: /SESSION|:401/.test(reason) ? 'signed-out' : /app-update/.test(reason) ? 'update' : /OWNER|COMPANY|DEVICE/.test(reason) ? 'blocked' : 'offline', reason: started ? reason : NOT_STARTED };
}

interface Said { readonly state: string; readonly reason?: string; readonly ask?: SecretSyncAnswer['ask']; readonly refused?: SecretSyncAnswer['refused']; readonly items?: SecretHistoryAnswer['items'] }
/** The same answer for a person: every id that `choose` and `restore` ask for stands in it, and never a value. */
function forPerson(answer: Said): string[] {
  const row = (id: string, words: readonly string[]) => `  ${[id, ...words].filter(Boolean).join(' · ')}`, ending = (last4: string) => last4 && `ends in ${last4}`;
  return [`vault: ${answer.state}${answer.reason ? ` · ${answer.reason}` : ''}`,
    ...(answer.ask ?? []).flatMap(ask => [`${ask.name}: ${ask.why} · eln secret choose ${ask.name} --use <id>`,
      ...ask.choices.map(one => row(one.id, [one.here ? 'this computer' : one.computer.name, one.at, one.deleted ? 'deleted' : ending(one.last4)]))]),
    ...(answer.refused ?? []).map(one => `${one.name || 'a key'}: not synced · ${one.reason}`),
    ...(answer.items ?? []).flatMap(item => [`${item.name}${item.deleted ? ' (deleted)' : ''}: eln secret restore ${item.name} --version <id>`,
      ...item.earlier.map(one => row(one.id, [one.computer.name, one.at, ending(one.last4), `until ${one.until}`]))])];
}

/** One command from start to end: opens the vault, asks, prints one line. */
async function once(value: SecretSyncCliOptions, deps: SecretSyncCliDeps, empty: object, work: (service: SecretSyncService) => Promise<Said>): Promise<void> {
  let answer: Said;
  try { const service = await serviceOf(value, deps); answer = service ? await work(service) : { ...empty, state: 'off' }; } catch (error) { answer = { ...empty, ...without(error, value, deps) }; }
  if (value.json) deps.log(JSON.stringify(answer)); else for (const line of forPerson(answer)) deps.log(line);
  deps.setExitCode(0);
}

/** One line at the start, one after each change, one at least every quarter of an hour, until standard input closes. */
async function watch(value: SecretSyncCliOptions, deps: SecretSyncCliDeps): Promise<void> {
  const input: NodeJS.ReadableStream = deps.stdin ?? process.stdin;
  // A closed input also lets go of a question that the server does not answer.
  const stop = new AbortController(), over = new Promise<void>(resolve => { stop.signal.addEventListener('abort', () => resolve(), { once: true }); }), end = () => stop.abort();
  input.once('end', end); input.once('close', end);
  // Between two questions to a server that could not be asked; a closed input ends it at once.
  const rest = async (ms: number) => { let timer: ReturnType<typeof setTimeout> | undefined; await Promise.race([over, new Promise(resolve => { timer = setTimeout(resolve, ms); })]); clearTimeout(timer); };
  try {
    if (!value.sessionStdin) input.resume(); // otherwise its first line is the sign-in, and reading that starts it
    const service = await Promise.race([serviceOf(value, deps, stop.signal), over]);
    if (stop.signal.aborted) return;
    if (!service) { deps.log(JSON.stringify({ ...nothing, state: 'off' })); return; }
    while (!stop.signal.aborted) {
      const answer = await Promise.race([service.sync(), over]);
      if (!answer) return;
      deps.log(JSON.stringify(answer));
      if (['closed', 'off', 'update', 'signed-out'].includes(answer.state)) return; // asking again changes nothing until a person or an update does
      if (answer.state !== 'synced') { await rest(answer.state === 'offline' ? policy.watch_retry_ms : policy.watch_interval_ms); continue; }
      // The quarter of an hour is kept also when the server holds an answer back.
      let due = false;
      const quarter = rest(deps.watchIntervalMs ?? policy.watch_interval_ms).then(() => { due = true; return true; });
      while (!due && !stop.signal.aborted) {
        const news = await Promise.race([service.waitForChange().catch(() => 'failed' as const), quarter]);
        if (news === true) break;
        if (news === 'failed') await Promise.race([rest(policy.watch_retry_ms), quarter]);
      }
    }
  } catch (error) { deps.log(JSON.stringify({ ...nothing, ...without(error, value, deps) })); } finally { stop.abort(); input.pause(); }
}

export async function syncMemberVault(value: SecretSyncCliOptions, deps: SecretSyncCliDeps, changed: readonly string[] = []): Promise<void> {
  if (value.watch) { await watch(value, deps); deps.setExitCode(0); return; }
  await once(value, deps, nothing, service => service.sync(changed.filter(isMemberSyncId)));
}

export function registerVaultChoiceCommands(secret: Command, deps: () => SecretSyncCliDeps): void {
  vaultSyncOptions(secret.command('choose <name>').description('Choose which value of a key stays when two computers changed it.')).requiredOption('--use <choice>', 'Which one: the id that sync printed').allowExcessArguments(false)
    .action((name: string, value: SecretSyncCliOptions & { use: string }) => once(value, deps(), nothing, service => service.choose(name, value.use)));
  vaultSyncOptions(secret.command('history [name]').description('Show earlier values of the member vault, without the values.')).allowExcessArguments(false)
    .action((name: string | undefined, value: SecretSyncCliOptions) => once(value, deps(), { items: [] }, service => service.history(name)));
  vaultSyncOptions(secret.command('restore <name>').description('Bring back an earlier value or a deleted key.')).requiredOption('--version <id>', 'Which one: the id that history printed').allowExcessArguments(false)
    .action((name: string, value: SecretSyncCliOptions & { version: string }) => once(value, deps(), nothing, service => service.restore(name, value.version)));
}

/** After a key was saved or removed here: only where this computer has a card and a sign-in, and it never fails the save. */
export async function syncAfterChange(names: readonly string[], deps: SecretSyncCliDeps): Promise<void> {
  const root = join(deps.stateDir ?? elanousStateRoot(), 'secret-backup');
  if (!names.some(isMemberSyncId) || !existsSync(join(root, 'identity.json')) || !existsSync(join(root, 'member.session'))) return;
  await syncMemberVault({}, { ...deps, log: () => {}, setExitCode: () => {} }, names).catch(() => undefined);
}
