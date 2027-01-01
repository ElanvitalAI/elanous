#!/usr/bin/env bun
// prepare-remote — RELEASE-HEAVY-STEPS-REMOTE (0.4.11 · OP 12-10 · diag seat-state/OP/RELEASE-ARG-DIAG-1210.md «추가 10:5x»).
//
// S: the release `prepare` (public export · PWA next build · bundle · e2e install) ran on the HQ. Its PWA build went through the
//    HQ offload shim, which snapshots the public-export checkout (a --depth 1 clone of the PUBLIC repo) and pushes it to the
//    agent mirror of a remote host — no host can ever take that commit (0.4.10: three ledger hosts in a row, all «shallow update
//    not allowed»), so prepare failed and OP re-ran it by hand on the HQ at load ~100.
// C: off the HQ the shims pass through; the cut commit is already on origin (cut-push · release/<v>); the gate hosts are in the
//    world ledger (hostsFor('full-gate') — heavy purpose, never the HQ).
// Q: how does prepare run off the HQ by default, never silently back on it?
// A: this script — the WHOLE prepare runs on the first ledger host whose agent mirror holds the cut (freshness check: the
//    commit, fetching release/<v> once if missing), the prepared dir comes back (rsync · e2e scratch left behind) with its
//    manifest re-pointed to the local paths, and the critpath that follows sees «already prepared». Remote infrastructure exhausted → alarm and prepare on HQ. Failed builds are retained across retries; exhaustion or repeated errors stops.
//
// 세 얼굴: 관측 = 호스트별 시도 줄(PREPARE_REMOTE host=… outcome=…) / 판단 근거 = 원장 호스트 순서 ⊕ 미러에 컷이 있나 /
//          수복과 인계 = 다음 호스트 → 인프라 소진 시 OP 경보 후 HQ 실행.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { keptBunShellDir } from '../../src/kit/server-bun/index.js';

export type Exec = (cmd: string, args: string[], input?: string) => { status: number | null; stdout: string; stderr: string };
const sh: Exec = (cmd, args, input) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', input, timeout: 60 * 60_000, maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=10', GIT_TERMINAL_PROMPT: '0' } });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? (r.error ? String(r.error) : '') };
};
const SSH = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10'];
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

function hqUser(): string | undefined { try { return userInfo().username; } catch { return undefined; } }

/** The remote half: mirror freshness → a detached checkout of the cut → `release prepare` into a scratch dir. Pure text. */
export function remotePrepareScript(o: { mirror: string; sha: string; version: string; redactionsB64?: string; leakHomeUser?: string }): string {
  if (!/^[0-9a-f]{40}$/u.test(o.sha)) throw new Error(`prepare-remote: cut must be a 40-hex commit: ${o.sha}`);
  if (!/^\d+\.\d+\.\d+(?:-[\w.]+)?$/u.test(o.version)) throw new Error(`prepare-remote: not a version: ${o.version}`);
  const m = o.mirror.startsWith('~/') ? `"$HOME/${o.mirror.slice(2)}"` : q(o.mirror);
  return [
    'set -e',
    'export PATH="$HOME/.bun/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"',
    `M=${m}; S=${o.sha}; V=${q(o.version)}`,
    // freshness: the cut must be in this host's mirror (one fetch of release/<v> when it is not) — a stale mirror is the next host
    'git -C "$M" cat-file -e "$S^{commit}" 2>/dev/null || git -C "$M" fetch -q origin "+refs/heads/release/$V:refs/heads/release/$V" 2>/dev/null || true',
    // a rehearsal cut is pushed to rehearsal/<v>-<sha12>, not release/<v>: fetch the commit itself (GitHub serves reachable SHAs)
    'git -C "$M" cat-file -e "$S^{commit}" 2>/dev/null || git -C "$M" fetch -q origin "$S" 2>/dev/null || true',
    'git -C "$M" cat-file -e "$S^{commit}" 2>/dev/null || { echo "PREPARE_REMOTE_MIRROR_STALE $S"; exit 3; }',
    'D=$(mktemp -d "${TMPDIR:-/tmp}/elanous-prepare-XXXXXX")',
    'echo "PREPARE_REMOTE_DIR=$D"',
    // the HQ's private redaction table travels with the run (0.4.10 live test: two gate hosts still had a 10-26 table → the export
    // refused «private redaction would change code identifiers») — written 0600 into the scratch dir, removed with it
    // the leak check's `absolute-home-path` marker is the EXPORTER's (HQ) home, not the build host's — on an ubuntu host it
    // otherwise bites test fixtures that spell ~/… (0.4.22 prepare: 97 false hits on every linux host)
    ...(o.leakHomeUser && /^[A-Za-z0-9._-]+$/u.test(o.leakHomeUser) ? [`export ELANOUS_LEAK_HOME_USER=${q(o.leakHomeUser)}`] : []),
    ...(o.redactionsB64 ? [`(umask 077; printf '%s' ${q(o.redactionsB64)} | base64 --decode > "$D/export-redactions.tsv")`, 'export ELANOUS_EXPORT_REDACTIONS="$D/export-redactions.tsv"'] : []),
    'set -o pipefail',
    'exec 3>&2',
    '{',
    'git -C "$M" worktree add -q --detach "$D/src" "$S"',
    // SERVER-BUN-PIN: this host may run a newer Bun than customers get. The package is made with the customers' one.
    `cd "$D/src"; if [ -f .bun-version ]; then b=${keptBunShellDir('$(tr -d "[:space:]" < .bun-version)')}; [`
      + ' ! -x "$b/bun" ] || export PATH="$b:$PATH"; echo "PREPARE_REMOTE_BUN=$(bun --version)"; fi',
    'bun install --frozen-lockfile',
    'echo PREPARE_REMOTE_BUILD_STARTED=1 >&3',
    'bun bin/elanous.mjs release prepare --version "$V" --source "$S" --out "$D/prep"',
    'test -s "$D/prep/release.json"',
    '} 2>&1 | tee "$D/full.log"',
    'echo "PREPARE_REMOTE_OK=$D/prep"',
  ].join('\n') + '\n';
}

/** Re-point a pulled manifest at its local home (publish pushes from publicDir and uploads from distDir). */
export function relocateManifest(dir: string, out: string): void {
  const p = join(dir, 'release.json');
  const m = JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>;
  writeFileSync(p, `${JSON.stringify({ ...m, publicDir: join(out, 'public'), distDir: join(out, 'dist'), preparedOn: m.preparedOn ?? 'remote' }, null, 2)}\n`);
}

export interface Attempt { host: string; outcome: 'ok' | 'push-failed' | 'infra-failed' | 'mirror-stale' | 'prepare-failed' | 'pull-failed'; detail: string }
export interface PrepareRemoteResult { ok: boolean; host?: string; attempts: Attempt[]; skipped?: string; failedBuilds?: Attempt[] }

/** Output consumed by the release graph; failed attempts must not be reported as recovery. */
export function formatPrepareRemoteResult(result: PrepareRemoteResult): string {
  const recovery = result.ok && result.failedBuilds?.length
    ? `PREPARE_REMOTE_RECOVERED=${JSON.stringify({ host: result.host, failedBuilds: result.failedBuilds })}\n`
    : '';
  return `${JSON.stringify(result)}\n${recovery}`;
}

// Normalize only volatile build-location and timing fields, not diagnostic numbers (e.g. TS codes).
function buildErrorKey(line: string): string {
  return line.replace(/(?:[A-Za-z]:)?\/[^\s:()]*\/elanous-prepare-[^\s/():]+/gu, '<work>')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\b/gu, '<time>')
    .replace(/\b\d+(?:\.\d+)?\s*ms\b/giu, '<duration>');
}

/** The host mirror as a push target (`host:path` · a ~/ path is relative to the remote home). */
export const mirrorTarget = (host: string, mirror: string): string => `${host}:${mirror.startsWith('~/') ? mirror.slice(2) : mirror}`;

export function prepareRemote(o: { version: string; sha: string; out: string; hosts: readonly string[]; mirror: string; repo?: string; redactions?: string | null; exec?: Exec; log?: (l: string) => void }): PrepareRemoteResult {
  const exec = o.exec ?? sh; const log = o.log ?? ((l: string) => process.stderr.write(`${l}\n`));
  if (existsSync(join(o.out, 'release.json'))) {
    const m = JSON.parse(readFileSync(join(o.out, 'release.json'), 'utf8')) as { sourceCommit?: string };
    if (m.sourceCommit === o.sha) return { ok: true, attempts: [], skipped: `already prepared at ${o.out}` };
    throw new Error(`${o.out} holds another prepare (${String(m.sourceCommit).slice(0, 12)}) — move it aside`);
  }
  const attempts: Attempt[] = [];
  const errors = new Set<string>();
  const buildErrors = new Map<string, string>();
  const failedBuilds: Attempt[] = [];
  const script = remotePrepareScript({ mirror: o.mirror, sha: o.sha, version: o.version, leakHomeUser: process.env.ELANOUS_LEAK_HOME_USER?.trim() || hqUser(), ...(o.redactions ? { redactionsB64: Buffer.from(o.redactions).toString('base64') } : {}) });
  for (const host of o.hosts) {
    // freshness: the host mirror has no forge access (0.4.10: «correct access rights» on two gate hosts) — the HQ pushes the cut as a
    // content-addressed gate ref (the same ref the gate desk uses · idempotent); the remote half then checks it is really there.
    if (o.repo) {
      const push = exec('git', ['-C', o.repo, 'push', '-q', mirrorTarget(host, o.mirror), `${o.sha}:refs/elanous/gate/${o.sha}`]);
      if (push.status !== 0) {
        attempts.push({ host, outcome: 'push-failed', detail: `mirror push rc ${push.status}` });
        log(`PREPARE_REMOTE host=${host} outcome=push-failed`);
        continue;
      }
    }
    const r = exec('ssh', [...SSH, host, 'bash', '-s'], script);
    const text = `${r.stdout}\n${r.stderr}`;
    const dir = /PREPARE_REMOTE_DIR=(\S+)/u.exec(text)?.[1];
    const cleanup = () => { if (dir) exec('ssh', [...SSH, host, 'bash', '-s'], `M=${o.mirror.startsWith('~/') ? `"$HOME/${o.mirror.slice(2)}"` : q(o.mirror)}; git -C "$M" worktree remove --force ${q(`${dir}/src`)} 2>/dev/null; rm -rf ${q(dir)}\n`); };
    // Keep diagnostics outside the prepared tree, including across a retry of the same cut.
    const failureDetail = () => {
      mkdirSync(dirname(o.out), { recursive: true });
      const local = mkdtempSync(`${o.out}.failure-${host.replace(/[^a-zA-Z0-9_.-]/gu, '_')}-`);
      const file = join(local, 'full.log');
      const pull = dir && exec('rsync', ['-t', '-e', `ssh ${SSH.join(' ')}`, `${host}:${dir}/full.log`, file]);
      if (pull && pull.status === 0 && statSync(file, { throwIfNoEntry: false })?.size) return `log=${file}`;
      // SSH may have failed before the log was created. Keep whatever the transport saw.
      const transcript = join(local, 'ssh.log');
      writeFileSync(transcript, text, { mode: 0o600 });
      return `full.log unavailable, transcript=${transcript}`;
    };
    if (/PREPARE_REMOTE_MIRROR_STALE/u.test(text)) { attempts.push({ host, outcome: 'mirror-stale', detail: 'cut not in the host mirror (release/<v> fetch failed)' }); log(`PREPARE_REMOTE host=${host} outcome=mirror-stale`); continue; }
    const prepDir = /PREPARE_REMOTE_OK=(\S+)/u.exec(text)?.[1];
    const infra = r.status === 255 || r.status === null || (r.status !== 0 && /unshallow|shallow update not allowed/iu.test(text));
    if (r.status !== 0 || !prepDir) {
      const outcome = infra ? 'infra-failed' : 'prepare-failed';
      const detail = `rc ${r.status} · ${failureDetail()}`;
      attempts.push({ host, outcome, detail });
      log(`PREPARE_REMOTE host=${host} outcome=${outcome} ${detail}`);
      cleanup();
      const file = / · log=(.+)$/u.exec(detail)?.[1];
      const contents = !infra && file ? readFileSync(file, 'utf8') : '';
      // The marker uses the original stderr; stdout contains untrusted install/build output.
      // A158 first-run health happens after the build and can be host-specific.
      if (!infra && /^PREPARE_REMOTE_BUILD_STARTED=1\r?$/mu.test(r.stderr)
          && !/A158 Nexus: [^\r\n]+/u.test(contents)) {
        failedBuilds.push({ host, outcome, detail });
        if (file && !/no space left on device|disk full|connection (?:lost|closed|reset)/iu.test(contents)) {
          const line = contents.split(/\r?\n/u).find(l => /\berror\b/iu.test(l) || /\(fail\)\s+\S/iu.test(l))?.trim();
          if (line) {
            const key = buildErrorKey(line);
            const first = buildErrors.get(key);
            if (first && first !== host) {
              const reason = `same build error on ${first} and ${host}: ${line}`;
              attempts[attempts.length - 1]!.detail = `${reason} · ${detail}`;
              log(`PREPARE_REMOTE ${reason}`);
              return { ok: false, attempts, failedBuilds };
            }
            if (!first) buildErrors.set(key, host);
          }
        }
        continue;
      }
      if (!infra && file) {
        const line = contents.split(/\r?\n/u).find(l => /\berror\b/iu.test(l))?.trim();
        if (line && !/no space left on device|disk full|connection (?:lost|closed|reset)/iu.test(contents)) {
          if (errors.has(line)) {
            log(`PREPARE_REMOTE repeated error: ${line}`);
            return { ok: false, attempts };
          }
          errors.add(line);
        }
      }
      continue;
    }
    const incoming = `${o.out}.incoming`;
    rmSync(incoming, { recursive: true, force: true }); mkdirSync(dirname(o.out), { recursive: true });
    const pull = exec('rsync', ['-a', '--delete', '--exclude', 'e2e-home', '--exclude', 'e2e-prefix', '--exclude', 'e2e-release', '--exclude', 'node_modules',
      '-e', `ssh ${SSH.join(' ')}`, `${host}:${prepDir}/`, `${incoming}/`]);
    if (pull.status !== 0 || !existsSync(join(incoming, 'release.json'))) {
      const detail = `rsync rc ${pull.status} · ${failureDetail()} · ${pull.stderr.trim().slice(-200)}`;
      attempts.push({ host, outcome: 'pull-failed', detail }); log(`PREPARE_REMOTE host=${host} outcome=pull-failed ${detail}`);
      rmSync(incoming, { recursive: true, force: true }); cleanup(); continue;
    }
    relocateManifest(incoming, o.out);
    renameSync(incoming, o.out);
    cleanup();
    attempts.push({ host, outcome: 'ok', detail: prepDir }); log(`PREPARE_REMOTE host=${host} outcome=ok`);
    return { ok: true, host, attempts, ...(failedBuilds.length ? { failedBuilds } : {}) };
  }
  // A failed build on the cut is not evidence that the infrastructure was exhausted.
  if (attempts.some(a => a.outcome === 'prepare-failed')) return { ok: false, attempts };
  log(`PREPARE_HQ_ALARM HQ last resort: ${attempts.map(a => a.host + ':' + a.outcome).join(', ') || 'no eligible ledger host'}`);
  const local = exec('bun', ['bin/elanous.mjs', 'release', 'prepare', '--version', o.version, '--source', o.sha, '--out', o.out]);
  const ok = local.status === 0 && existsSync(join(o.out, 'release.json'));
  attempts.push({ host: 'hq', outcome: ok ? 'ok' : 'prepare-failed', detail: `local prepare rc ${local.status}` });
  return { ok, host: 'hq', attempts };
}

if (import.meta.main) {
  const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
  const version = arg('version') ?? ''; const sha = (arg('cut') ?? '').trim().toLowerCase(); const out = arg('out') ?? '';
  try {
    const { hostsFor, laneHosts } = await import('../../src/kit/resource-facts/route.js');
    const { GATE_REMOTE_DEFAULTS } = await import('../../src/self-implement/gate-remote.js');
    // RESOURCE-READINESS-CONTRACT: candidates (ledger or a given --hosts) pass the release-prepare lane (base ⊕ work tree ⊕ git identity)
    const lane = laneHosts('release-prepare', arg('hosts')?.split(',').filter(Boolean) ?? hostsFor('full-gate'));
    for (const [h, why] of Object.entries(lane.refused)) process.stderr.write(`PREPARE_REMOTE host=${h} outcome=not-ready why=${why}\n`);
    const hosts = lane.ok;
    // the export's private redaction table is this (HQ) host's — the one public-export reads here (ELANOUS_EXPORT_REDACTIONS or ~/.elanous)
    const table = process.env.ELANOUS_EXPORT_REDACTIONS?.trim() || join(homedir(), '.elanous', 'export-redactions.tsv');
    const r = prepareRemote({ version, sha, out, hosts, mirror: arg('mirror') ?? GATE_REMOTE_DEFAULTS.mirror, repo: arg('repo') ?? process.cwd(),
      redactions: existsSync(table) ? readFileSync(table, 'utf8') : null });
    process.stdout.write(formatPrepareRemoteResult(r));
    if (!r.ok) process.stderr.write(`prepare-remote: prepare failed (${r.attempts.map(a => `${a.host}:${a.outcome}`).join(' · ')}) (RELEASE-HEAVY-STEPS-REMOTE)\n`);
    process.exit(r.ok ? 0 : 1);
  } catch (e) { process.stderr.write(`prepare-remote: ${e instanceof Error ? e.message : String(e)}\n`); process.exit(1); }
}
