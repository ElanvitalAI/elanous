// SECRETS-SSOT-GCP (대표 12-09 15:2x) · `eln secret ssot pull|push|rotate|shell-sync|status`.
// S: shell keys lived as ~/.cache/<file> per machine, filled by an AWS refresh script that no longer exists; a new HQ had no source.
// C: one key change meant hand-editing every machine; the HQ vault and the shells drifted apart.
// Q: how does one write reach the SSOT, the HQ mirror and every operator shell, with values never in argv/logs?
// A: GCP Secret Manager is the SSOT (graphs/policies/secret-ssot.yaml). The HQ `eln secret` store mirrors it (`pull`). `rotate`
//    writes SSOT first, then the mirror, then pushes <cache_dir>/<file> (0600, atomic) to every host the registry topic selects,
//    over ssh stdin. The existing shell loader stays: it reads those files cache-first, so open shells follow on their next command.
// 세 얼굴: 관측 = `status` (names · sha256 prefix per tier) · 판단 근거 = the policy YAML ⊕ host-registry topic · 수복과 인계 = an
//          SSOT read error overwrites nothing (fail-closed) · an unreachable host is named in the result for the next shell-sync.
// Output is names, counts and 8-char digests only. A value is never printed, logged or accepted as an argument.
import type { Command } from 'commander';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

/** `aliases` = other vault ids that must hold the same value (e.g. a plugin's `cred:gemini.api_key` secretRef). */
export interface SsotKey { readonly name: string; readonly file: string; readonly aliases: readonly string[] }
/** SSOT-VAULT-KEYS (OP 12-10 16:0x): a key that lives in the SSOT and the HQ mirror only — never written to operator shells
 *  (a service host reads it through its own narrow identity · e.g. an event-only provider key). */
export interface SsotVaultKey { readonly name: string; readonly aliases: readonly string[] }
export interface SsotPolicy {
  readonly ssot: { readonly backend: 'gcp'; readonly project: string; readonly labels: Readonly<Record<string, string>> };
  readonly shell: { readonly topic: string; readonly cacheDir: string; readonly keys: readonly SsotKey[] };
  readonly vault?: { readonly keys: readonly SsotVaultKey[] };
}

/** The SSOT store (GCP Secret Manager in production · a map in tests). `set` adds a new version and stamps labels. */
export interface SsotStore {
  get(name: string): Promise<string | undefined>;
  /** Labels on the SSOT secret (validity · rotated_at) — absent when the secret is absent. */
  labels?(name: string): Promise<Readonly<Record<string, string>> | undefined>;
  set(name: string, value: string, labels: Readonly<Record<string, string>>): Promise<void>;
}
export interface ShellTarget { readonly host: string; readonly local: boolean }

export interface SsotCliDeps {
  readonly policy?: () => SsotPolicy;
  readonly ssot?: (policy: SsotPolicy) => SsotStore;
  readonly getLocal: (id: string) => Promise<string | undefined>;
  readonly setLocal: (id: string, value: string) => Promise<void>;
  readonly initializeBackend: () => void;
  /** Headquarters keys are about to enter this vault: record it as a company vault, or refuse when it is a person's. */
  readonly markCompanyVault?: () => void;
  readonly targets?: (topic: string) => ShellTarget[];
  /** Write one cache file on a host (value via stdin for remote hosts). Throws on failure. */
  readonly writeHostFile?: (t: ShellTarget, cacheDir: string, file: string, value: string) => Promise<void>;
  /** sha256 prefixes of the named cache files on a host (missing → absent). */
  readonly readHostDigests?: (t: ShellTarget, cacheDir: string, files: readonly string[]) => Promise<Record<string, string>>;
  readonly promptSecret: (message: string) => Promise<string | undefined>;
  readonly readStdin?: () => Promise<string | undefined>;
  readonly now?: () => Date;
  readonly output: { log: (line: string) => void; error: (line: string) => void };
  readonly setExitCode: (code: number) => void;
}

const NAME = /^[A-Z][A-Z0-9_]{0,127}$/;
const FILE = /^[a-z0-9][a-z0-9_.-]{0,127}$/;
const PROJECT = /^[a-z][a-z0-9-]{4,61}[a-z0-9]$/;
const ALIAS = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const REL_DIR = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;

/** One value per secret: trailing line breaks (cache files end with one · some old ones with two) are dropped, nothing else. */
export function normalizeValue(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const v = raw.replace(/[\r\n]+$/, '');
  return v.trim() === '' || /[\0\r\n]/.test(v) ? undefined : v;
}
export const digest8 = (v: string | undefined): string => v === undefined ? '-' : createHash('sha256').update(v).digest('hex').slice(0, 8);

export function parseSsotPolicy(text: string): SsotPolicy {
  const d = parseYaml(text) as Record<string, any> | null;
  if (!d || d.version !== 1) throw new Error('secret-ssot policy: version 1 required');
  const s = d.ssot ?? {}, sh = d.shell ?? {};
  if (s.backend !== 'gcp') throw new Error('secret-ssot policy: ssot.backend must be gcp');
  if (typeof s.project !== 'string' || !PROJECT.test(s.project)) throw new Error('secret-ssot policy: ssot.project invalid');
  const labels: Record<string, string> = {};
  for (const [k, v] of Object.entries(s.labels ?? {})) if (typeof v === 'string') labels[k] = v;
  if (typeof sh.topic !== 'string' || !sh.topic) throw new Error('secret-ssot policy: shell.topic required');
  if (typeof sh.cache_dir !== 'string' || !REL_DIR.test(sh.cache_dir) || sh.cache_dir.split('/').includes('..')) throw new Error('secret-ssot policy: shell.cache_dir must be relative');
  if (!Array.isArray(sh.keys) || !sh.keys.length) throw new Error('secret-ssot policy: shell.keys required');
  const seen = new Set<string>();
  const keys = sh.keys.map((k: any, i: number) => {
    if (typeof k?.name !== 'string' || !NAME.test(k.name) || typeof k?.file !== 'string' || !FILE.test(k.file)) throw new Error(`secret-ssot policy: shell.keys[${i}] invalid`);
    if (seen.has(k.name)) throw new Error(`secret-ssot policy: duplicate ${k.name}`);
    seen.add(k.name);
    const aliases = k.aliases === undefined ? [] : k.aliases;
    if (!Array.isArray(aliases) || !aliases.every((a: unknown) => typeof a === 'string' && ALIAS.test(a))) throw new Error(`secret-ssot policy: shell.keys[${i}].aliases invalid`);
    return { name: k.name, file: k.file, aliases };
  });
  const vk = d.vault?.keys ?? [];
  if (!Array.isArray(vk)) throw new Error('secret-ssot policy: vault.keys must be a list');
  const vaultKeys = vk.map((k: any, i: number) => {
    if (typeof k?.name !== 'string' || !NAME.test(k.name)) throw new Error(`secret-ssot policy: vault.keys[${i}] invalid`);
    if (seen.has(k.name)) throw new Error(`secret-ssot policy: duplicate ${k.name}`);
    seen.add(k.name);
    const aliases = k.aliases === undefined ? [] : k.aliases;
    if (!Array.isArray(aliases) || !aliases.every((a: unknown) => typeof a === 'string' && ALIAS.test(a))) throw new Error(`secret-ssot policy: vault.keys[${i}].aliases invalid`);
    return { name: k.name, aliases };
  });
  return { ssot: { backend: 'gcp', project: s.project, labels }, shell: { topic: sh.topic, cacheDir: sh.cache_dir, keys }, vault: { keys: vaultKeys } };
}

export const ssotPolicyPath = (repo = resolve(import.meta.dir, '../..')): string => join(repo, 'graphs', 'policies', 'secret-ssot.yaml');
const defaultPolicy = (): SsotPolicy => parseSsotPolicy(readFileSync(ssotPolicyPath(), 'utf8'));

/** GCP Secret Manager through the SDK (ADC) — in-process, so a value never rides a child's argv. */
export function gcpSsotStore(policy: SsotPolicy): SsotStore {
  let client: any = null;
  const c = async () => {
    if (client) return client;
    const sdk = await import('@google-cloud/secret-manager');
    client = new sdk.SecretManagerServiceClient();
    return client;
  };
  const parent = `projects/${policy.ssot.project}`;
  return {
    async get(name) {
      try {
        const [res] = await (await c()).accessSecretVersion({ name: `${parent}/secrets/${name}/versions/latest` });
        const data = res?.payload?.data;
        return data ? Buffer.from(data).toString('utf8') : undefined;
      } catch (err) {
        if ((err as { code?: number }).code === 5) return undefined;
        throw new Error(`ssot read failed for ${name}`);
      }
    },
    async labels(name) {
      try {
        const [sec] = await (await c()).getSecret({ name: `${parent}/secrets/${name}` });
        return (sec?.labels ?? {}) as Record<string, string>;
      } catch (err) {
        if ((err as { code?: number }).code === 5) return undefined;
        throw new Error(`ssot label read failed for ${name}`);
      }
    },
    async set(name, value, labels) {
      const cl = await c();
      try { await cl.createSecret({ parent, secretId: name, secret: { replication: { automatic: {} }, labels } }); }
      catch (err) {
        if ((err as { code?: number }).code !== 6) throw new Error(`ssot create failed for ${name}`);
        await cl.updateSecret({ secret: { name: `${parent}/secrets/${name}`, labels }, updateMask: { paths: ['labels'] } });
      }
      await cl.addSecretVersion({ parent: `${parent}/secrets/${name}`, payload: { data: Buffer.from(value, 'utf8') } });
    },
  };
}

/** Hosts for a host-registry topic (world registry tags · no host literal). The HQ row is written locally. */
async function defaultTargets(topic: string): Promise<ShellTarget[]> {
  const [{ resourceFacts }, { loadHostTagSchema, selectFrom }] = await Promise.all([import('../kit/resource-facts/facts.js'), import('../kit/resource-facts/host-tags.js')]);
  const schema = loadHostTagSchema();
  const sel = schema.topics[topic]?.select;
  if (!sel) throw new Error(`host-registry topic ${topic} missing`);
  const hosts = resourceFacts({ fresh: true }).hosts.map((h) => ({ ...h, tags: h.tags ?? [], state: h.state ?? 'active', registryHealth: h.registryHealth ?? 'ready' }));
  return selectFrom(hosts, sel, schema).map((h) => ({ host: h.host, local: h.hq === true }));
}

function runSsh(host: string, script: string, input?: string): Promise<string> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._@-]{0,253}$/.test(host)) return Promise.reject(new Error('invalid host'));
  return new Promise((res, rej) => {
    const child = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, script], { stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'] });
    let out = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
    child.stdout?.on('data', (d: Buffer) => { out += d.toString('utf8'); });
    child.once('error', () => { clearTimeout(timer); rej(new Error('ssh failed')); });
    child.once('close', (code) => { clearTimeout(timer); code === 0 ? res(out) : rej(new Error('ssh failed')); });
    if (input !== undefined) child.stdin?.end(input);
  });
}

async function defaultWriteHostFile(t: ShellTarget, cacheDir: string, file: string, value: string): Promise<void> {
  if (!FILE.test(file) || !REL_DIR.test(cacheDir)) throw new Error('invalid path');
  const body = `${value}\n`;
  if (t.local) {
    const dir = join(homedir(), cacheDir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = join(dir, `.${file}.${process.pid}.tmp`);
    writeFileSync(tmp, body, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, join(dir, file));
    return;
  }
  await runSsh(t.host, `umask 077; mkdir -p "$HOME/${cacheDir}" && t=$(mktemp "$HOME/${cacheDir}/.${file}.XXXXXX") && cat > "$t" && chmod 600 "$t" && mv -f "$t" "$HOME/${cacheDir}/${file}"`, body);
}

async function defaultReadHostDigests(t: ShellTarget, cacheDir: string, files: readonly string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const safe = files.filter((f) => FILE.test(f));
  if (t.local) {
    for (const f of safe) { try { out[f] = digest8(normalizeValue(readFileSync(join(homedir(), cacheDir, f), 'utf8'))); } catch { /* absent */ } }
    return out;
  }
  // Remote: hash there, ship only «file digest» lines (a value never crosses back).
  const script = `cd "$HOME/${cacheDir}" 2>/dev/null || exit 0; h() { if command -v sha256sum >/dev/null; then sha256sum; else shasum -a 256; fi; }; for f in ${safe.join(' ')}; do [ -f "$f" ] && printf '%s ' "$f" && printf '%s' "$(cat "$f")" | h | cut -c1-8; done`;
  for (const line of (await runSsh(t.host, script)).split('\n')) {
    const [f, d] = line.trim().split(/\s+/);
    if (f && d) out[f] = d;
  }
  return out;
}

/** SSOT ⇄ mirror keys: the shell keys ⊕ the vault-only keys (a vault key has no shell file — `file: ''` · never shell-synced). */
const ssotKeys = (policy: SsotPolicy): SsotKey[] => [...policy.shell.keys, ...(policy.vault?.keys ?? []).map((k) => ({ name: k.name, file: '', aliases: k.aliases }))];
const isShellKey = (policy: SsotPolicy, k: SsotKey) => policy.shell.keys.some((s) => s.name === k.name);
function pick(policy: SsotPolicy, names: string | undefined, opts: { shellOnly?: boolean } = {}): SsotKey[] | string {
  const all = opts.shellOnly ? [...policy.shell.keys] : ssotKeys(policy);
  if (names === undefined) return all;
  const wanted = [...new Set(names.split(',').map((n) => n.trim()).filter(Boolean))];
  const unknown = wanted.filter((n) => !all.some((k) => k.name === n));
  if (!wanted.length || unknown.length) {
    const vaultOnly = opts.shellOnly ? unknown.filter((n) => (policy.vault?.keys ?? []).some((k) => k.name === n)) : [];
    return vaultOnly.length ? `vault-only key(s) are never written to shells: ${vaultOnly.join(', ')}` : `not in secret-ssot.yaml: ${unknown.join(', ') || '(none named)'}`;
  }
  return all.filter((k) => wanted.includes(k.name));
}

/** Where a command was when it failed — named in the error line (ids and stages only, never a value). */
interface At { id: string; stage: string }
const at0 = (): At => ({ id: '-', stage: 'init' });
/** A failure reason that is safe to print: an ELANOUS_* code or this file's own «… failed for NAME» line; else the error class. */
export function safeReason(err: unknown): string {
  const m = err instanceof Error ? err.message : '';
  if (/^[A-Z][A-Z0-9_]{2,80}$/.test(m) || /^ssot [a-z ]{2,20} failed for [A-Za-z0-9_.:-]{1,128}$/.test(m)) return m;
  return err instanceof Error ? err.name : 'unknown';
}
const failLine = (cmd: string, at: At, err: unknown): string => `secret ssot ${cmd} failed at ${at.id} (${at.stage}): ${safeReason(err)}`;

/** Write the name and every alias into the vault (a plugin secretRef follows the same SSOT key). */
async function setMirror(deps: Pick<SsotCliDeps, 'setLocal'>, k: SsotKey, value: string, at: At = at0()): Promise<void> {
  at.id = k.name; at.stage = 'mirror-write';
  await deps.setLocal(k.name, value);
  for (const a of k.aliases) { at.id = a; at.stage = 'mirror-write alias'; await deps.setLocal(a, value); }
}

/** An SSOT value labelled `validity=invalid…` is never copied anywhere (a dead key must not overwrite a live one). */
async function ssotInvalid(store: SsotStore, name: string): Promise<boolean> {
  const l = store.labels ? await store.labels(name) : undefined;
  return typeof l?.validity === 'string' && l.validity.startsWith('invalid');
}

export interface ShellSyncRow { host: string; written: number; failed: string[]; unreachable: boolean }

/** Push the mirror's values to every target host (or only `onlyHost`). Missing mirror values are skipped and named. */
export async function shellSync(deps: Required<Pick<SsotCliDeps, 'writeHostFile'>> & Pick<SsotCliDeps, 'getLocal'>, policy: SsotPolicy, keys: readonly SsotKey[], targets: readonly ShellTarget[], dryRun: boolean): Promise<{ rows: ShellSyncRow[]; missing: string[] }> {
  const values = new Map<string, string>();
  const missing: string[] = [];
  keys = keys.filter((k) => k.file !== ''); // a vault-only key is never written to a shell host (SSOT-VAULT-KEYS)
  for (const k of keys) { const v = normalizeValue(await deps.getLocal(k.name)); if (v === undefined) missing.push(k.name); else values.set(k.name, v); }
  const rows: ShellSyncRow[] = [];
  for (const t of targets) {
    const row: ShellSyncRow = { host: t.host, written: 0, failed: [], unreachable: false };
    for (const k of keys) {
      const v = values.get(k.name);
      if (v === undefined) continue;
      if (dryRun) { row.written++; continue; }
      if (row.unreachable) { row.failed.push(k.name); continue; }
      try { await deps.writeHostFile(t, policy.shell.cacheDir, k.file, v); row.written++; }
      catch { row.failed.push(k.name); if (row.written === 0 && !t.local) row.unreachable = true; }
    }
    rows.push(row);
  }
  return { rows, missing };
}

export function registerSecretSsotCommands(secret: Command, deps: SsotCliDeps): Command {
  const out = deps.output;
  const policyOf = deps.policy ?? defaultPolicy;
  const storeOf = deps.ssot ?? gcpSsotStore;
  const targetsOf = deps.targets ? async (t: string) => deps.targets!(t) : defaultTargets;
  const writeHostFile = deps.writeHostFile ?? defaultWriteHostFile;
  const readHostDigests = deps.readHostDigests ?? defaultReadHostDigests;
  const now = deps.now ?? (() => new Date());
  const stamp = (p: SsotPolicy) => ({ ...p.ssot.labels, rotated_at: now().toISOString().slice(0, 10).replaceAll('-', '') });
  const fail = (msg: string, code = 1) => { out.error(msg); deps.setExitCode(code); };

  const ssot = secret.command('ssot').description('SSOT (GCP Secret Manager) ⇄ HQ mirror ⇄ operator shells — names only, values never printed (graphs/policies/secret-ssot.yaml)');

  // Lesson 12-09 (GEMINI): the mirror held a NEW key set by hand while the SSOT still held the OLD dead one. A blind pull would have
  // put the dead key back everywhere. So: a name whose mirror and SSOT both hold different values is a conflict — reported, never
  // overwritten — unless --prefer names the winner; an SSOT value labelled validity=invalid… is never pulled.
  ssot.command('pull').description('SSOT → this vault (the HQ mirror). A new HQ runs this once. Conflicts (both sides set, different) are reported, not overwritten, unless --prefer ssot.')
    .option('--names <list>', 'comma-separated subset').option('--dry-run', 'show which names would change')
    .option('--prefer <side>', 'resolve conflicts: ssot (overwrite the mirror)')
    .action(async (o: { names?: string; dryRun?: boolean; prefer?: string }) => {
      const at = at0();
      try {
        deps.initializeBackend();
        const p = policyOf(); const keys = pick(p, o.names);
        if (typeof keys === 'string') return fail(`secret ssot pull: ${keys}`, 2);
        if (o.prefer !== undefined && o.prefer !== 'ssot') return fail('secret ssot pull: --prefer takes ssot', 2);
        const store = storeOf(p); const changed: string[] = []; const absent: string[] = []; const conflicts: string[] = []; const invalid: string[] = [];
        for (const k of keys) {
          at.id = k.name; at.stage = 'ssot-read';
          const remote = normalizeValue(await store.get(k.name));
          if (remote === undefined) { absent.push(k.name); continue; }
          if (await ssotInvalid(store, k.name)) { invalid.push(k.name); continue; }
          at.stage = 'mirror-read';
          const mine = normalizeValue(await deps.getLocal(k.name));
          if (mine !== undefined && mine !== remote && o.prefer !== 'ssot') { conflicts.push(k.name); continue; }
          const stale = [k.name, ...k.aliases];
          let same = true;
          for (const id of stale) { at.id = id; if (normalizeValue(await deps.getLocal(id)) !== remote) same = false; }
          // This name is, or is about to be, a headquarters key in this vault.
          if (!o.dryRun) deps.markCompanyVault?.();
          if (same) continue;
          changed.push(k.name);
          if (!o.dryRun) await setMirror(deps, k, remote, at);
        }
        out.log(JSON.stringify({ pulled: o.dryRun ? [] : changed, wouldChange: o.dryRun ? changed : [], absentInSsot: absent, invalidInSsot: invalid, conflicts, unchanged: keys.length - changed.length - absent.length - invalid.length - conflicts.length }));
        if (conflicts.length) out.error(`secret ssot pull: ${conflicts.length} conflict(s) left untouched (${conflicts.join(', ')}) — check \`status\`, then \`push --prefer mirror\` or \`pull --prefer ssot\``);
        deps.setExitCode(conflicts.length ? 4 : 0);
      } catch (err) { fail(`${failLine('pull', at, err)} — names before it were applied, nothing after it`); }
    });

  ssot.command('push').description('This vault → SSOT for names the SSOT lacks. A differing live SSOT value is a conflict (reported) unless --prefer mirror; an SSOT value labelled validity=invalid… is replaced.')
    .option('--names <list>', 'comma-separated subset').option('--dry-run', 'show which names would change')
    .option('--prefer <side>', 'resolve conflicts: mirror (add a new SSOT version)')
    .action(async (o: { names?: string; dryRun?: boolean; prefer?: string }) => {
      const at = at0();
      try {
        deps.initializeBackend();
        const p = policyOf(); const keys = pick(p, o.names);
        if (typeof keys === 'string') return fail(`secret ssot push: ${keys}`, 2);
        if (o.prefer !== undefined && o.prefer !== 'mirror') return fail('secret ssot push: --prefer takes mirror', 2);
        const store = storeOf(p); const changed: string[] = []; const absent: string[] = []; const conflicts: string[] = [];
        for (const k of keys) {
          at.id = k.name; at.stage = 'mirror-read';
          const local = normalizeValue(await deps.getLocal(k.name));
          if (local === undefined) { absent.push(k.name); continue; }
          at.stage = 'ssot-read';
          const remote = normalizeValue(await store.get(k.name));
          if (remote === local) continue;
          if (remote !== undefined && o.prefer !== 'mirror' && !(await ssotInvalid(store, k.name))) { conflicts.push(k.name); continue; }
          changed.push(k.name);
          at.stage = 'ssot-write';
          if (!o.dryRun) await store.set(k.name, local, stamp(p));
        }
        out.log(JSON.stringify({ pushed: o.dryRun ? [] : changed, wouldChange: o.dryRun ? changed : [], absentLocally: absent, conflicts }));
        if (conflicts.length) out.error(`secret ssot push: ${conflicts.length} conflict(s) left untouched (${conflicts.join(', ')}) — check \`status\` (rotated_at · validity), then --prefer mirror`);
        deps.setExitCode(conflicts.length ? 4 : 0);
      } catch (err) { fail(failLine('push', at, err)); }
    });

  ssot.command('rotate').description('Set one key everywhere: hidden prompt (or stdin pipe) → SSOT → this vault → every shell host.')
    .argument('<name>', 'key name from secret-ssot.yaml (e.g. GEMINI_API_KEY)')
    .action(async (name: string) => {
      const at = at0(); at.id = name;
      try {
        deps.initializeBackend();
        const p = policyOf(); const keys = pick(p, name);
        if (typeof keys === 'string') return fail(`secret ssot rotate: ${keys}`, 2);
        const raw = deps.readStdin ? await deps.readStdin() : undefined;
        const value = normalizeValue(raw) ?? normalizeValue(await deps.promptSecret(`${name} (input hidden): `));
        if (value === undefined) return fail('secret ssot rotate: empty or multi-line value refused', 2);
        at.stage = 'ssot-write';
        await storeOf(p).set(name, value, stamp(p));
        at.stage = 'ssot-read-back';
        if (normalizeValue(await storeOf(p).get(name)) !== value) return fail('secret ssot rotate: SSOT read-back mismatch — mirror untouched');
        await setMirror(deps, keys[0]!, value, at);
        // Hosts are a separate step: SSOT and mirror are already written; a host that cannot be reached is a warning (exit 3),
        // and a failure to even list the hosts is named — never a reason to report the rotate itself as failed.
        let rows: ShellSyncRow[] = []; let hostsError: string | undefined;
        try {
          at.id = name; at.stage = 'shell-sync';
          rows = isShellKey(p, keys[0]!) ? (await shellSync({ getLocal: deps.getLocal, writeHostFile }, p, keys, await targetsOf(p.shell.topic), false)).rows : [];
        } catch (err) { hostsError = safeReason(err); }
        out.log(JSON.stringify({ rotated: name, digest: digest8(value), ssot: 'ok', mirror: 'ok', hosts: rows, ...(hostsError ? { hostsError } : {}) }));
        for (const r of rows) if (r.failed.length) out.error(`secret ssot rotate: ${r.host} not updated (${r.unreachable ? 'unreachable' : r.failed.join(', ')}) — run \`shell-sync --host ${r.host}\` when it is back`);
        deps.setExitCode(hostsError || rows.some((r) => r.failed.length) ? 3 : 0);
      } catch (err) { fail(failLine('rotate', at, err)); }
    });

  ssot.command('shell-sync').description('HQ mirror → <cache_dir>/<file> (0600) on every host of the registry topic (ssh stdin).')
    .option('--names <list>', 'comma-separated subset').option('--host <name>', 'only this target host').option('--dry-run', 'names and hosts only')
    .action(async (o: { names?: string; host?: string; dryRun?: boolean }) => {
      try {
        deps.initializeBackend();
        const p = policyOf(); const keys = pick(p, o.names, { shellOnly: true });
        if (typeof keys === 'string') return fail(`secret ssot shell-sync: ${keys}`, 2);
        let targets = await targetsOf(p.shell.topic);
        if (o.host) targets = targets.filter((t) => t.host === o.host);
        if (!targets.length) return fail(`secret ssot shell-sync: no host selected by topic ${p.shell.topic}${o.host ? ` (${o.host})` : ''}`, 2);
        const r = await shellSync({ getLocal: deps.getLocal, writeHostFile }, p, keys, targets, o.dryRun === true);
        out.log(JSON.stringify({ dryRun: o.dryRun === true, missingInMirror: r.missing, hosts: r.rows }));
        deps.setExitCode(r.rows.some((x) => x.failed.length) ? 3 : 0);
      } catch (err) { fail(failLine('shell-sync', { id: '-', stage: 'targets' }, err)); }
    });

  ssot.command('status').description('Per key: SSOT · mirror · each host — sha256 prefixes and «same/drift/missing» (no values).')
    .option('--json', 'machine-readable')
    .action(async (o: { json?: boolean }) => {
      try {
        deps.initializeBackend();
        const p = policyOf(); const store = storeOf(p);
        const targets = await targetsOf(p.shell.topic);
        const hostDigests: Record<string, Record<string, string> | null> = {};
        for (const t of targets) { try { hostDigests[t.host] = await readHostDigests(t, p.shell.cacheDir, p.shell.keys.map((k) => k.file)); } catch { hostDigests[t.host] = null; } }
        const rows = [];
        for (const k of ssotKeys(p)) {
          const shellKey = isShellKey(p, k);
          const s = digest8(normalizeValue(await store.get(k.name)));
          const m = digest8(normalizeValue(await deps.getLocal(k.name)));
          const hosts: Record<string, string> = {};
          if (shellKey) for (const t of targets) { const h = hostDigests[t.host]; hosts[t.host] = h === null ? 'unreachable' : (h![k.file] ?? '-') === s ? 'same' : h![k.file] ? 'drift' : 'missing'; }
          const l = store.labels ? await store.labels(k.name) : undefined;
          rows.push({ name: k.name, ...(shellKey ? {} : { scope: 'vault-only' }), ssot: s, ...(l?.validity ? { validity: l.validity } : {}), ...(l?.rotated_at ? { rotatedAt: l.rotated_at } : {}), mirror: m === s ? 'same' : m === '-' ? 'missing' : 'drift', hosts });
        }
        if (o.json) out.log(JSON.stringify(rows));
        else for (const r of rows) out.log(`${r.name}\tssot=${r.ssot}${r.validity ? `(${r.validity})` : ''}\tmirror=${r.mirror}\t${Object.entries(r.hosts).map(([h, v]) => `${h}=${v}`).join(' ')}`);
        deps.setExitCode(0);
      } catch (err) { fail(failLine('status', { id: '-', stage: 'read' }, err)); }
    });
  return ssot;
}
