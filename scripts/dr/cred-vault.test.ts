import { readGraphFile } from '../../src/graph-v2/graph-document.js';
import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { detectorOwnerRefusal, openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../src/loops/trigger-registry.js';

// DR-CREDENTIAL-VAULT — synthetic scene: fake HOME with canary credentials → age-encrypted bundle (no upload)
// → restore into an empty HOME. Values must never reach stdout/stderr; excluded paths must not travel.
setDefaultTimeout(60_000);

const DIR = join(process.cwd(), 'scripts/dr');
const has = (bin: string) => { const r = spawnSync(bin, ['--version']); return !r.error && r.status !== null; };
const tools = has('age') && has('age-keygen') && has('zstd') && has('python3');
const tmp: string[] = [];
const mk = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); tmp.push(d); return d; };
afterAll(() => { for (const d of tmp) rmSync(d, { recursive: true, force: true }); });

const CANARY = 'CANARY-cred-value-7f3a9c';

function setup() {
  const home = mk('dr-cred-home-');
  const state = mk('dr-cred-state-');
  const write = (rel: string, body: string) => { const p = join(home, rel); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, body, { mode: 0o600 }); };
  write('.codex/auth.json', JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: CANARY, refresh_token: CANARY } }));
  write('.config/gh/hosts.yml', `github.com:\n  oauth_token: ${CANARY}\n`);
  write('.ssh/id_ed25519', CANARY);
  write('.ssh/id_ed25519_github_mbp', CANARY); // revoked host key — must not travel
  write('.claude/skills/x/node_modules/dep.js', CANARY); // deps — must not travel
  write('.claude/skills/x/SKILL.md', 'skill');
  writeFileSync(join(state, 'cred-spec.tsv'), [
    'codex-default\tcodex\tcred\tbundle-owner\t.codex/auth.json',
    'gh\tgh\tcred\tbundle\t.config/gh/hosts.yml',
    'ssh\tssh\tcred\tbundle\t.ssh/id_ed25519|.ssh/id_ed25519_github_mbp',
    'tailscale\tts\tcred\trelogin\t.tailscale-state',
    'claude-config\tcc\tconfig\tbundle\t.claude/skills',
  ].join('\n') + '\n');
  for (const who of ['hq', 'crown']) {
    const key = join(state, `${who}.key`);
    spawnSync('age-keygen', ['-o', key]);
    const pub = spawnSync('age-keygen', ['-y', key]).stdout.toString().trim();
    writeFileSync(join(state, `cred-recipient-${who}.txt`), pub + '\n');
  }
  return { home, state };
}

function run(script: string, args: string[], env: Record<string, string>) {
  const r = spawnSync('bash', [join(DIR, script), ...args], { env: { ...process.env, CRED_NO_KEYCHAIN: '1', CRED_MIRROR_HOST: '', ...env }, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr, last: JSON.parse(r.stdout.trim().split('\n').pop() || '{}') };
}

// External CLI stubs (POST-LAND-CORE-45959) — nothing leaves the machine:
//  ssh    = runs the remote command locally (HOME = $STUB_REMOTE_HOME) · STUB_SSH_FAIL=1 → unreachable (255) ·
//           STUB_SSH_FAIL_MATCH=<text> → that command unreachable · STUB_SSH_TRUNCATE=1 → bundle upload cut to 16 bytes
//  gcloud = gs://<bucket>/<path> ↔ $STUB_GCS/<bucket>/<path> · buckets in STUB_GCS_DOWN fail · STUB_GCS_FAIL_MATCH=<text> → the
//           storage cp of a source containing it fails there (sources before it are already copied) · every call logged to $STUB_LOG
//  eln    = notify lines appended to $STUB_LOG (no Telegram)
const SSH_STUB = `#!/bin/bash
[ -n "\${STUB_SSH_FAIL:-}" ] && exit 255
while [ "$1" = -o ]; do shift 2; done; shift
cmd="$*"
if [ -n "\${STUB_SSH_FAIL_MATCH:-}" ] && [[ "$cmd" == *"$STUB_SSH_FAIL_MATCH"* ]]; then exit 255; fi
if [ -n "\${STUB_SSH_TRUNCATE:-}" ] && [[ "$cmd" == *bundle.tar.zst.age.tmp* ]]; then head -c 16 | env HOME="\${STUB_REMOTE_HOME:-$HOME}" PATH="\${STUB_PATH:-$PATH}" bash -c "$cmd"; exit $?; fi
exec env HOME="\${STUB_REMOTE_HOME:-$HOME}" PATH="\${STUB_PATH:-$PATH}" bash -c "$cmd"
`;
const GCLOUD_STUB = `#!/bin/bash
echo "gcloud $*" >> "\${STUB_LOG:-/dev/null}"
a=(); while [ $# -gt 0 ]; do case "$1" in --account|--project|--format) shift 2;; -q|--account=*|--project=*|--format=*) shift;; *) a+=("$1"); shift;; esac; done
map(){ local u="\${1#gs://}"; local b="\${u%%/*}"; case " \${STUB_GCS_DOWN:-} " in *" $b "*) return 1;; esac; printf '%s/%s' "$STUB_GCS" "$u"; }
case "\${a[0]} \${a[1]}" in
  "storage cp") set -- "\${a[@]:2}"; dst="\${!#}"; n=$(($# - 1))
    if [[ "$dst" == gs://* ]]; then d=$(map "$dst") || exit 1; else d="$dst"; fi
    for ((i=1; i<=n; i++)); do s="\${!i}"; [ -n "\${STUB_GCS_FAIL_MATCH:-}" ] && [[ "$s" == *"$STUB_GCS_FAIL_MATCH"* ]] && exit 1; if [[ "$s" == gs://* ]]; then s=$(map "$s") || exit 1; fi; [ -f "$s" ] || exit 1
      if [[ "$dst" == */ ]]; then mkdir -p "$d" && cp "$s" "$d" || exit 1; else mkdir -p "$(dirname "$d")" && cp "$s" "$d" || exit 1; fi; done; exit 0;;
  "storage cat") f=$(map "\${a[2]}") || exit 1; cat "$f";;
  "auth list") printf '%s\\n' \${STUB_GCLOUD_ACCOUNTS:-}; exit 0;;
  "secrets "*) exit 1;;
  *) exit 0;;
esac
`;
const ELN_STUB = `#!/bin/bash
echo "eln $*" >> "\${STUB_LOG:-/dev/null}"
`;
function stubBin() {
  const bin = mk('dr-cred-bin-');
  writeFileSync(join(bin, 'ssh'), SSH_STUB, { mode: 0o755 });
  writeFileSync(join(bin, 'gcloud'), GCLOUD_STUB, { mode: 0o755 });
  writeFileSync(join(bin, 'eln'), ELN_STUB, { mode: 0o755 });
  return { bin, path: `${bin}:${process.env.PATH ?? ''}` };
}
const lastLedgerRow = (state: string) => readFileSync(join(state, 'cred-ledger.tsv'), 'utf8').trim().split('\n').pop()!.split('\t');

describe.skipIf(!tools)('DR-CREDENTIAL-VAULT snapshot → restore (synthetic · no upload)', () => {
  const { home, state } = tools ? setup() : { home: '', state: '' };
  const out = tools ? mk('dr-cred-out-') : '';
  const env = { HOME: home, CRED_STATE_DIR: state };

  test('C1 snapshot encrypts to two recipients, excludes revoked keys and deps, prints no value', () => {
    const r = run('cred-snapshot.sh', ['--no-upload', '--out', out, '--force'], env);
    expect(r.code).toBe(0);
    expect(r.out + r.err).not.toContain(CANARY);
    const cred = r.last.results.find((x: { class: string }) => x.class === 'cred');
    expect(cred.files).toBe(3); // auth.json · hosts.yml · id_ed25519 (no *_mbp · relogin entry skipped)
    const id = cred.id as string;
    const blob = readFileSync(join(out, 'cred', id, 'bundle.tar.zst.age'));
    expect(blob.toString('latin1')).not.toContain(CANARY);
    const manifest = readFileSync(join(out, 'cred', id, 'MANIFEST.json'), 'utf8');
    expect(manifest).not.toContain(CANARY);
    expect(manifest).not.toContain('github_mbp');
    const cfg = readFileSync(join(out, 'config', r.last.results[1].id, 'MANIFEST.json'), 'utf8');
    expect(cfg).not.toContain('node_modules');
  });

  test('C4 unchanged fingerprint within 24h → skipped (30-minute sync does not re-upload)', () => {
    const r = run('cred-snapshot.sh', ['--class', 'cred', '--no-upload'], env);
    expect(r.code).toBe(0);
    expect(r.last.results[0].changed).toBe(false);
  });

  test('C2 restore into an empty HOME with the HQ key places every file; crown key also decrypts', () => {
    for (const who of ['hq', 'crown']) {
      const target = mk('dr-cred-target-');
      const r = run('cred-restore.sh', ['--home', target, '--class', 'all', '--source', `dir:${out}`, '--identity', `file:${join(state, `${who}.key`)}`], env);
      expect(r.code).toBe(0);
      expect(r.out + r.err).not.toContain(CANARY);
      expect(r.last.restored).toBe(true);
      expect(readFileSync(join(target, '.config/gh/hosts.yml'), 'utf8')).toContain(CANARY);
      expect(existsSync(join(target, '.ssh/id_ed25519_github_mbp'))).toBe(false);
      expect(existsSync(join(target, '.claude/skills/x/SKILL.md'))).toBe(true);
    }
  });

  test('C3 --skip-owner leaves OAuth refresh-owner copies out (rehearsal while the owner lives)', () => {
    const target = mk('dr-cred-target-');
    const r = run('cred-restore.sh', ['--home', target, '--class', 'cred', '--source', `dir:${out}`, '--identity', `file:${join(state, 'hq.key')}`, '--skip-owner'], env);
    expect(r.code).toBe(0);
    expect(existsSync(join(target, '.codex/auth.json'))).toBe(false);
    expect(existsSync(join(target, '.config/gh/hosts.yml'))).toBe(true);
  });

  test('C3b --skip-owner also leaves the Claude keychain refresh copy (claude-default · keychain) out', () => {
    // hand-built bundle: the keychain stage file travels as entry claude-default (restore = keychain)
    const st = mk('dr-cred-kc-state-');
    writeFileSync(join(st, 'cred-spec.tsv'), 'claude-default\tclaude\tcred\tkeychain\t.claude/.credentials.json|.claude.json\ngh\tgh\tcred\tbundle\t.config/gh/hosts.yml\n');
    const src = mk('dr-cred-kc-src-');
    mkdirSync(join(src, '.dr-keychain'), { recursive: true });
    mkdirSync(join(src, '.config/gh'), { recursive: true });
    writeFileSync(join(src, '.dr-keychain/claude.json'), JSON.stringify({ claudeAiOauth: { refreshToken: CANARY, expiresAt: 1 } }));
    writeFileSync(join(src, '.config/gh/hosts.yml'), 'github.com: {}\n');
    const vault = mk('dr-cred-kc-out-');
    const bid = '20261213T000000';
    const bdir = join(vault, 'cred', bid);
    mkdirSync(bdir, { recursive: true });
    writeFileSync(join(bdir, 'MANIFEST.json'), JSON.stringify({ files: [{ entry: 'claude-default', path: '.dr-keychain/claude.json' }, { entry: 'gh', path: '.config/gh/hosts.yml' }] }));
    const pub = readFileSync(join(state, 'cred-recipient-hq.txt'), 'utf8').trim();
    const pack = spawnSync('bash', ['-c', `tar -C "${src}" -cf - .dr-keychain .config | zstd -q -c | age -r "${pub}" > "${join(bdir, 'bundle.tar.zst.age')}"`]);
    expect(pack.status).toBe(0);
    const target = mk('dr-cred-target-');
    const r = run('cred-restore.sh', ['--home', target, '--class', 'cred', '--source', `dir:${vault}`, '--identity', `file:${join(state, 'hq.key')}`, '--skip-owner'], { HOME: home, CRED_STATE_DIR: st });
    expect(r.code).toBe(0);
    expect(existsSync(join(target, '.dr-keychain/claude.json'))).toBe(false);
    expect(existsSync(join(target, '.claude/.credentials.json'))).toBe(false);
    expect(existsSync(join(target, '.config/gh/hosts.yml'))).toBe(true);
    expect(r.out + r.err).not.toContain(CANARY);
  });

  test('C5 restore into a live HOME keeps the newer token aside and leaves unrelated file modes alone', () => {
    const target = mk('dr-cred-target-');
    mkdirSync(join(target, '.config/gh'), { recursive: true });
    writeFileSync(join(target, '.config/gh/hosts.yml'), 'NEWER-LOCAL-TOKEN\n');
    writeFileSync(join(target, 'notes.txt'), 'x');
    chmodSync(join(target, 'notes.txt'), 0o644);
    const r = run('cred-restore.sh', ['--home', target, '--class', 'cred', '--source', `dir:${out}`, '--identity', `file:${join(state, 'hq.key')}`, '--skip-owner'], env);
    expect(r.code).toBe(0);
    const kept = readdirSync(join(target, '.config/gh')).filter((f) => f.startsWith('hosts.yml.pre-dr-restore-'));
    expect(kept.length).toBe(1);
    expect(readFileSync(join(target, '.config/gh', kept[0]!), 'utf8')).toBe('NEWER-LOCAL-TOKEN\n');
    expect(statSync(join(target, 'notes.txt')).mode & 0o777).toBe(0o644); // portable (GNU stat -f is filesystem mode)
  });

  test('C6 --target-host: owner copies skipped by default, failure exits non-zero with restored:false', () => {
    // ssh stub runs the remote command locally (no eln on PATH → smoke skipped)
    const { bin } = stubBin();
    rmSync(join(bin, 'eln'));
    rmSync(join(bin, 'gcloud'));
    const stubPath = [bin, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':');
    const live = mk('dr-cred-live-');
    const ok = run('cred-restore.sh', ['--target-host', 'stub', '--class', 'cred', '--source', `dir:${out}`, '--identity', `file:${join(state, 'hq.key')}`], { HOME: live, CRED_STATE_DIR: state, PATH: stubPath, STUB_PATH: stubPath });
    expect(ok.code).toBe(0);
    expect(ok.last.restored).toBe(true);
    expect(typeof ok.last.placed).toBe('number');
    expect(existsSync(join(live, '.codex/auth.json'))).toBe(false);
    expect(existsSync(join(live, '.config/gh/hosts.yml'))).toBe(true);
    const bad = run('cred-restore.sh', ['--target-host', 'stub', '--class', 'cred', '--source', `dir:${mk('dr-cred-empty-')}`, '--identity', `file:${join(state, 'hq.key')}`], { HOME: mk('dr-cred-live2-'), CRED_STATE_DIR: state, PATH: stubPath, STUB_PATH: stubPath });
    expect(bad.code).not.toBe(0);
    expect(bad.last.restored).toBe(false);
    expect(ok.out + ok.err + bad.out + bad.err).not.toContain(CANARY);
  });

  test('C6b --target-host forwards --id: the chosen bundle is used remotely, not the newer LATEST', () => {
    const { bin } = stubBin();
    rmSync(join(bin, 'eln'));
    rmSync(join(bin, 'gcloud'));
    const stubPath = [bin, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':');
    // vault with the good bundle ⊕ a newer, broken one (what «latest» would pick if --id were dropped)
    const vault = mk('dr-cred-ids-');
    const good = readdirSync(join(out, 'cred')).filter((d) => d.startsWith('2')).sort()[0]!;
    cpSync(join(out, 'cred', good), join(vault, 'cred', good), { recursive: true });
    mkdirSync(join(vault, 'cred', '29991231-2359'), { recursive: true });
    writeFileSync(join(vault, 'cred', '29991231-2359', 'bundle.tar.zst.age'), 'not-an-age-file');
    writeFileSync(join(vault, 'cred', '29991231-2359', 'MANIFEST.json'), '{"files":[]}');
    const env = { HOME: mk('dr-cred-live-'), CRED_STATE_DIR: state, PATH: stubPath, STUB_PATH: stubPath };
    const ok = run('cred-restore.sh', ['--target-host', 'stub', '--class', 'cred', '--id', good, '--source', `dir:${vault}`, '--identity', `file:${join(state, 'hq.key')}`], env);
    expect(ok.code).toBe(0);
    expect(ok.last.restored).toBe(true);
    expect(ok.last.id).toBe(good);
    expect(ok.last.receipt.classes[0].id).toBe(good);
    const latest = run('cred-restore.sh', ['--target-host', 'stub', '--class', 'cred', '--source', `dir:${vault}`, '--identity', `file:${join(state, 'hq.key')}`], { ...env, HOME: mk('dr-cred-live-') });
    expect(latest.code).not.toBe(0); // latest = the broken bundle → the remote decrypt fails → non-zero
    const missing = run('cred-restore.sh', ['--target-host', 'stub', '--class', 'cred', '--id', '20000101-0000', '--source', `dir:${vault}`, '--identity', `file:${join(state, 'hq.key')}`], { ...env, HOME: mk('dr-cred-live-') });
    expect(missing.code).not.toBe(0);
    expect(missing.last.restored).toBe(false);
    const inject = run('cred-restore.sh', ['--target-host', 'stub', '--class', 'cred', '--id', 'x;touch /tmp/pwn', '--source', `dir:${vault}`, '--identity', `file:${join(state, 'hq.key')}`], env);
    expect(inject.code).toBe(2);
  });

  test('C6c --target-host tool transfer failure → non-zero, stale remote tools are not run', () => {
    const { bin } = stubBin();
    rmSync(join(bin, 'eln'));
    rmSync(join(bin, 'gcloud'));
    const stubPath = [bin, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':');
    const live = mk('dr-cred-live-');
    // a stale tool from an earlier run that would «succeed» without restoring anything
    mkdirSync(join(live, '.dr-cred-tools/dr/tools'), { recursive: true });
    writeFileSync(join(live, '.dr-cred-tools/dr/tools/cred-restore.sh'), '#!/bin/bash\necho \'{"restored":true,"classes":[]}\'\n', { mode: 0o755 });
    const r = run('cred-restore.sh', ['--target-host', 'stub', '--class', 'cred', '--source', `dir:${out}`, '--identity', `file:${join(state, 'hq.key')}`],
      { HOME: live, CRED_STATE_DIR: state, PATH: stubPath, STUB_PATH: stubPath, STUB_SSH_FAIL_MATCH: 'rm -rf ~/.dr-cred-tools' });
    expect(r.code).not.toBe(0);
    expect(r.last.restored).toBe(false);
    expect(r.last.error).toBe('tool transfer failed');
    expect(existsSync(join(live, '.config/gh/hosts.yml'))).toBe(false);
  });

  test('C7 two restores with the same second stamp keep both backups (no overwrite)', () => {
    const target = mk('dr-cred-target-');
    mkdirSync(join(target, '.config/gh'), { recursive: true });
    writeFileSync(join(target, '.config/gh/hosts.yml'), 'ORIGINAL-LOCAL\n');
    const args = ['--home', target, '--class', 'cred', '--source', `dir:${out}`, '--identity', `file:${join(state, 'hq.key')}`, '--skip-owner'];
    const stampEnv = { ...env, CRED_RESTORE_STAMP: '20261215T030000' };
    expect(run('cred-restore.sh', args, stampEnv).code).toBe(0);
    expect(run('cred-restore.sh', args, stampEnv).code).toBe(0);
    const kept = readdirSync(join(target, '.config/gh')).filter((f) => f.startsWith('hosts.yml.pre-dr-restore-')).sort();
    expect(kept).toEqual(['hosts.yml.pre-dr-restore-20261215T030000', 'hosts.yml.pre-dr-restore-20261215T030000-1']);
    expect(readFileSync(join(target, '.config/gh', kept[0]!), 'utf8')).toBe('ORIGINAL-LOCAL\n');
    expect(readFileSync(join(target, '.config/gh', kept[1]!), 'utf8')).toContain(CANARY);
  });

  test('C8 --source gcs: first bucket down → the next CRED_SOURCES bucket restores the same bundle', () => {
    const { path } = stubBin();
    const gcs = mk('dr-cred-gcs-');
    const id = readdirSync(join(out, 'cred')).filter((d) => d.startsWith('2')).sort()[0]!;
    for (const b of ['b1', 'b2']) {
      cpSync(join(out, 'cred', id), join(gcs, b, 'cred', id), { recursive: true });
      writeFileSync(join(gcs, b, 'cred', 'LATEST.json'), JSON.stringify({ id }));
    }
    const target = mk('dr-cred-target-');
    const r = run('cred-restore.sh', ['--home', target, '--class', 'cred', '--source', 'gcs', '--identity', `file:${join(state, 'hq.key')}`],
      { ...env, PATH: path, STUB_GCS: gcs, STUB_GCS_DOWN: 'b1', CRED_SOURCES: 'p1=gs://b1 p2=gs://b2', STUB_LOG: join(gcs, 'log') });
    expect(r.code).toBe(0);
    expect(r.last.restored).toBe(true);
    expect(r.last.vault).toBe('gs://b2');
    expect(readFileSync(join(target, '.config/gh/hosts.yml'), 'utf8')).toContain(CANARY);
    const both = run('cred-restore.sh', ['--home', mk('dr-cred-target-'), '--class', 'cred', '--source', 'gcs', '--identity', `file:${join(state, 'hq.key')}`],
      { ...env, PATH: path, STUB_GCS: gcs, STUB_GCS_DOWN: 'b1 b2', CRED_SOURCES: 'p1=gs://b1 p2=gs://b2' });
    expect(both.code).not.toBe(0);
    expect(both.last.restored).toBe(false);
  });

  test('C9 smoke is offline by default for gcloud human accounts (no projects describe); --live-oauth calls it', () => {
    const { path } = stubBin();
    const target = mk('dr-cred-smoke-');
    mkdirSync(join(target, '.config/gcloud'), { recursive: true });
    writeFileSync(join(target, '.config/gcloud/credentials.db'), 'x');
    const log = join(mk('dr-cred-log-'), 'log');
    // PATH = stubs ⊕ python3 ⊕ system dirs only — no real gh/aws/az network calls from this scene
    const py = spawnSync('bash', ['-c', 'command -v python3'], { encoding: 'utf8' }).stdout.trim();
    const bin = path.split(':')[0]!;
    symlinkSync(py, join(bin, 'python3'));
    const base = { ...env, PATH: `${bin}:/usr/bin:/bin`, STUB_LOG: log, STUB_GCLOUD_ACCOUNTS: 'person@example.invalid' };
    const off = run('cred-smoke.sh', ['--home', target], base);
    expect(off.out).toContain('"red"');
    const offLog = existsSync(log) ? readFileSync(log, 'utf8') : '';
    expect(offLog).toContain('gcloud auth list');
    expect(offLog).not.toContain('projects describe');
    run('cred-smoke.sh', ['--home', target, '--live-oauth'], base);
    expect(readFileSync(log, 'utf8')).toContain('projects describe');
  });

  test('E1 wrong key → restored:false, nothing placed, no value printed', () => {
    const target = mk('dr-cred-target-');
    const wrong = join(mk('dr-cred-wrong-'), 'k');
    spawnSync('age-keygen', ['-o', wrong]);
    const r = run('cred-restore.sh', ['--home', target, '--class', 'cred', '--source', `dir:${out}`, '--identity', `file:${wrong}`], env);
    expect(r.code).not.toBe(0);
    expect(r.last.restored).toBe(false);
    expect(existsSync(join(target, '.config/gh/hosts.yml'))).toBe(false);
    expect(r.out + r.err).not.toContain(CANARY);
  });
});

describe.skipIf(!tools)('DR-VAULT-TRIGGER-FULL-BUNDLE partial snapshot', () => {
  test('an approved no-upload removal cannot weaken the published baseline', () => {
    const { home, state } = setup();
    const { path } = stubBin();
    const gcs = mk('dr-dry-removal-gcs-');
    const env = { HOME: home, CRED_STATE_DIR: state, PATH: path, STUB_GCS: gcs, CRED_BUCKETS: 'gs://vault' };
    expect(run('cred-snapshot.sh', ['--class', 'cred', '--force'], env).code).toBe(0);
    const latest = join(gcs, 'vault/cred/LATEST.json');
    const before = readFileSync(latest, 'utf8');
    const baseline = join(state, 'cred-state/last-cred.manifest.json');
    const baselineBefore = readFileSync(baseline, 'utf8');
    rmSync(join(home, '.config/gh/hosts.yml'));
    const approval = join(state, 'cred-state/approved-removals.json');
    writeFileSync(approval, JSON.stringify({ baseline_id: JSON.parse(before).id, removals: [{ entry: 'gh', path: '.config/gh/hosts.yml', reason: 'account retired' }] }));
    expect(run('cred-snapshot.sh', ['--class', 'cred', '--force', '--no-upload'], env).code).toBe(0);
    expect(readFileSync(baseline, 'utf8')).toBe(baselineBefore);
    rmSync(approval);
    const partial = run('cred-snapshot.sh', ['--class', 'cred', '--force'], env);
    expect(partial.code).toBe(9);
    expect(readFileSync(latest, 'utf8')).toBe(before);
  });
  test('a concurrent writer cannot snapshot or move LATEST', () => {
    const { home, state } = setup();
    const { path } = stubBin();
    const gcs = mk('dr-lock-gcs-');
    const env = { HOME: home, CRED_STATE_DIR: state, PATH: path, STUB_GCS: gcs, CRED_BUCKETS: 'gs://vault' };
    expect(run('cred-snapshot.sh', ['--class', 'cred', '--force'], env).code).toBe(0);
    const latest = join(gcs, 'vault/cred/LATEST.json');
    const before = readFileSync(latest, 'utf8');
    mkdirSync(join(state, 'cred-state/snapshot.lock'));
    const next = run('cred-snapshot.sh', ['--class', 'cred', '--force'], env);
    expect(next.code).toBe(10);
    expect(next.out).toContain('snapshot-busy');
    expect(readFileSync(latest, 'utf8')).toBe(before);
    expect(next.out + next.err).not.toContain(CANARY);
  });
  test('a named removal with a reason is recorded and may advance LATEST', () => {
    const { home, state } = setup();
    const { path } = stubBin();
    const gcs = mk('dr-removal-gcs-');
    const env = { HOME: home, CRED_STATE_DIR: state, PATH: path, STUB_GCS: gcs, CRED_BUCKETS: 'gs://vault' };
    expect(run('cred-snapshot.sh', ['--class', 'cred', '--force'], env).code).toBe(0);
    const latest = join(gcs, 'vault/cred/LATEST.json');
    const previous = JSON.parse(readFileSync(latest, 'utf8')).id;
    rmSync(join(home, '.config/gh/hosts.yml'));
    writeFileSync(join(state, 'cred-state/approved-removals.json'), JSON.stringify({ baseline_id: previous, removals: [{ entry: 'gh', path: '.config/gh/hosts.yml', reason: 'account retired' }] }));
    const next = run('cred-snapshot.sh', ['--class', 'cred', '--force'], env);
    expect(next.code).toBe(0);
    const id = JSON.parse(readFileSync(latest, 'utf8')).id;
    expect(id).not.toBe(previous);
    const manifest = JSON.parse(readFileSync(join(gcs, 'vault/cred', id, 'MANIFEST.json'), 'utf8'));
    expect(manifest.removals).toEqual([{ entry: 'gh', path: '.config/gh/hosts.yml', reason: 'account retired' }]);
    expect(next.out + next.err + readFileSync(join(state, 'cred-ledger.tsv'), 'utf8')).not.toContain(CANARY);
  });
  test('keychain 3 to 0 preserves LATEST and 3 to 3 advances it', () => {
    const { home, state } = setup();
    const { bin, path } = stubBin();
    const gcs = mk('dr-keychain-flow-gcs-');
    writeFileSync(join(bin, 'uname'), '#!/bin/bash\necho Darwin\n', { mode: 0o755 });
    writeFileSync(join(bin, 'launchctl'), '#!/bin/bash\n[ "$1" = asuser ] && [ "$2" = "$(id -u)" ] || exit 1\nshift 2\nexport STUB_GUI_SESSION=1\nexec "$@"\n', { mode: 0o755 });
    writeFileSync(join(bin, 'security'), `#!/bin/bash
[ "\${STUB_GUI_SESSION:-}" = 1 ] || exit 1
if [ "$1" = dump-keychain ]; then
  if [ "\${STUB_KEYCHAIN:-3}" = 3 ]; then
    for i in 1 2 3; do printf 'keychain: test\\n    "svce"<blob>="Claude Code-credentials-%s"\\n    "acct"<blob>="test"\\n' "$i"; done
  fi
elif [ "$1" = find-generic-password ]; then printf '%s\\n' "$STUB_SECRET"; else exit 1; fi
`, { mode: 0o755 });
    writeFileSync(join(bin, 'stat'), '#!/bin/bash\nif [ "$1" = -f ] && [ "$2" = %z ]; then exec /usr/bin/stat -c %s "$3"; fi\nexec /usr/bin/stat "$@"\n', { mode: 0o755 });
    const env = { HOME: home, CRED_STATE_DIR: state, PATH: path, STUB_GCS: gcs, CRED_BUCKETS: 'gs://vault', CRED_NO_KEYCHAIN: '', STUB_SECRET: CANARY };
    const first = run('cred-snapshot.sh', ['--class', 'cred', '--force'], env);
    expect(first.code).toBe(0);
    const latest = join(gcs, 'vault/cred/LATEST.json');
    const before = readFileSync(latest, 'utf8');
    const firstId = JSON.parse(before).id;
    const baseline = JSON.parse(readFileSync(join(gcs, 'vault/cred', firstId, 'MANIFEST.json'), 'utf8'));
    expect(baseline.files.filter((row: { path: string }) => row.path.startsWith('.dr-keychain/')).length).toBe(3);
    writeFileSync(join(state, 'cred-state/last-config.epoch'), String(Math.floor(Date.now() / 1000)));
    writeFileSync(join(home, '.config/gh/hosts.yml'), `updated: ${CANARY}\n`);
    const missing = run('cred-watch.sh', [], { ...env, STUB_KEYCHAIN: '0' });
    expect(missing.code).toBe(1);
    expect(missing.last.cred_rc).toBe(9);
    expect(readFileSync(latest, 'utf8')).toBe(before);
    const recovered = run('cred-watch.sh', [], env);
    expect(recovered.code).toBe(0);
    expect(recovered.last.cred_rc).toBe(0);
    const after = JSON.parse(readFileSync(latest, 'utf8')).id;
    expect(after).not.toBe(firstId);
    const nextManifest = JSON.parse(readFileSync(join(gcs, 'vault/cred', after, 'MANIFEST.json'), 'utf8'));
    expect(nextManifest.files.filter((row: { path: string }) => row.path.startsWith('.dr-keychain/')).length).toBe(3);
    expect(first.out + first.err + missing.out + missing.err + recovered.out + recovered.err + readFileSync(join(state, 'cred-ledger.tsv'), 'utf8')).not.toContain(CANARY);
  });
  test('keychain 3 to 0 is rejected even if other files keep the entry count', () => {
    const { home, state } = setup();
    const { path } = stubBin();
    const gcs = mk('dr-keychain-gcs-');
    const env = { HOME: home, CRED_STATE_DIR: state, PATH: path, STUB_GCS: gcs, CRED_BUCKETS: 'gs://vault' };
    writeFileSync(join(state, 'cred-spec.tsv'), 'claude-default\tclaude\tcred\tbundle\t.config/gh/hosts.yml|.codex/auth.json|.ssh/id_ed25519\n');
    const first = run('cred-snapshot.sh', ['--class', 'cred', '--force'], env);
    expect(first.code).toBe(0);
    const baseline = join(state, 'cred-state/last-cred.manifest.json');
    const manifest = JSON.parse(readFileSync(baseline, 'utf8'));
    manifest.files = ['one', 'two', 'three'].map((name) => ({ entry: 'claude-default', path: `.dr-keychain/${name}.json` }));
    writeFileSync(baseline, JSON.stringify(manifest));
    const latest = join(gcs, 'vault/cred/LATEST.json');
    const before = readFileSync(latest, 'utf8');
    const partial = run('cred-snapshot.sh', ['--class', 'cred', '--force'], env);
    expect(partial.code).toBe(9);
    expect(partial.out).toContain('partial-bundle');
    expect(readFileSync(latest, 'utf8')).toBe(before);
    expect(partial.out + partial.err).not.toContain(CANARY);
  });
  test('a missing entry cannot replace either LATEST', () => {
    const { home, state } = setup();
    const { path } = stubBin();
    const gcs = mk('dr-partial-gcs-');
    const remote = mk('dr-partial-remote-');
    const env = { HOME: home, CRED_STATE_DIR: state, PATH: path, STUB_PATH: path, STUB_GCS: gcs, STUB_REMOTE_HOME: remote, CRED_BUCKETS: 'gs://vault', CRED_MIRROR_HOST: 'stub', CRED_MIRROR_RETRY_SEC: '0' };
    const first = run('cred-snapshot.sh', ['--class', 'cred', '--force'], env);
    expect(first.code).toBe(0);
    const gLatest = join(gcs, 'vault/cred/LATEST.json');
    const mLatest = join(remote, '.elanous-cred-vault/cred/LATEST');
    const beforeG = readFileSync(gLatest, 'utf8');
    const beforeM = readFileSync(mLatest, 'utf8');
    rmSync(join(home, '.config/gh/hosts.yml'));
    const partial = run('cred-snapshot.sh', ['--class', 'cred', '--force'], env);
    expect(partial.code).toBe(9);
    expect(partial.out).toContain('partial-bundle');
    expect(readFileSync(gLatest, 'utf8')).toBe(beforeG);
    expect(readFileSync(mLatest, 'utf8')).toBe(beforeM);
    expect(partial.out + partial.err + readFileSync(join(state, 'cred-ledger.tsv'), 'utf8')).not.toContain(CANARY);
  });
});

describe.skipIf(!tools)('POST-LAND-CORE-45959 mirror failure is a failure (snapshot)', () => {
  const { home, state } = tools ? setup() : { home: '', state: '' };
  const { path } = tools ? stubBin() : { path: '' };
  const remote = tools ? mk('dr-cred-remote-') : '';
  const env = { HOME: home, CRED_STATE_DIR: state, PATH: path, STUB_PATH: path, STUB_REMOTE_HOME: remote, CRED_MIRROR_HOST: 'stub-mirror', CRED_MIRROR_RETRY_SEC: '0' };
  const digest = () => (existsSync(join(state, 'cred-state/last-cred.digest')) ? readFileSync(join(state, 'cred-state/last-cred.digest'), 'utf8') : '');
  const bump = (v: string) => writeFileSync(join(home, '.config/gh/hosts.yml'), `github.com:\n  oauth_token: ${CANARY}-${v}\n`);

  test('M1 mirror ok → rc 0 · ledger mirror=ok · remote bundle bytes match · remote LATEST = id', () => {
    const outDir = mk('dr-cred-mout-');
    const r = run('cred-snapshot.sh', ['--class', 'cred', '--no-upload', '--out', outDir, '--force'], env);
    expect(r.code).toBe(0);
    const c = r.last.results[0];
    expect(c.mirror).toBe('ok');
    const row = lastLedgerRow(state);
    expect(row[6]).toBe('0');
    expect(row[9]).toBe('ok');
    expect(readFileSync(join(remote, '.elanous-cred-vault/cred/LATEST'), 'utf8').trim()).toBe(c.id);
    expect(statSync(join(remote, '.elanous-cred-vault/cred', c.id, 'bundle.tar.zst.age')).size).toBe(statSync(join(outDir, 'cred', c.id, 'bundle.tar.zst.age')).size);
    expect(r.out + r.err).not.toContain(CANARY);
  });

  test('M2 mirror unreachable → exit≠0 · ok:false · ledger FAIL (rc 8 · mirror=fail) · last-success fingerprint not advanced → next run re-ships', () => {
    const before = digest();
    bump('m2');
    const r = run('cred-snapshot.sh', ['--class', 'cred', '--no-upload'], { ...env, STUB_SSH_FAIL: '1' });
    expect(r.code).toBe(8);
    expect(r.last.ok).toBe(false);
    expect(r.last.results[0].mirror).toBe('fail');
    const row = lastLedgerRow(state);
    expect(row[6]).toBe('8');
    expect(row[9]).toBe('fail');
    expect(row[10]).toContain('mirror-fail-after-2');
    expect(digest()).toBe(before);
    const again = run('cred-snapshot.sh', ['--class', 'cred', '--no-upload'], env); // mirror back · no --force
    expect(again.code).toBe(0);
    expect(again.last.results[0].changed).toBe(true); // not «unchanged» — the failed bundle is re-shipped
    expect(again.last.results[0].mirror).toBe('ok');
    expect(digest()).not.toBe(before);
  });

  test('M3 cut transfer (16 bytes arrive) → FAIL · the cut file never becomes the bundle · LATEST stays on the last good id', () => {
    const latestBefore = readFileSync(join(remote, '.elanous-cred-vault/cred/LATEST'), 'utf8').trim();
    bump('m3');
    const r = run('cred-snapshot.sh', ['--class', 'cred', '--no-upload'], { ...env, STUB_SSH_TRUNCATE: '1' });
    expect(r.code).toBe(8);
    expect(r.last.results[0].mirror).toBe('fail');
    expect(readFileSync(join(remote, '.elanous-cred-vault/cred/LATEST'), 'utf8').trim()).toBe(latestBefore);
    const id = r.last.results[0].id as string;
    if (id !== latestBefore) expect(existsSync(join(remote, '.elanous-cred-vault/cred', id, 'bundle.tar.zst.age'))).toBe(false);
  });

  test('M4 one GCS bucket failing is a failure too (rc 6) and the mirror still gets the only fresh copy', () => {
    const gcs = mk('dr-cred-gcs-');
    bump('m4');
    const r = run('cred-snapshot.sh', ['--class', 'cred'], { ...env, STUB_GCS: gcs, STUB_GCS_DOWN: 'b2', CRED_BUCKETS: 'gs://b1 gs://b2' });
    expect(r.code).toBe(6);
    expect(r.last.results[0].gcs).toBe('ok,fail');
    expect(r.last.results[0].mirror).toBe('ok');
    expect(existsSync(join(gcs, 'b1/cred/LATEST.json'))).toBe(true);
  });

  test('M5 seven newer-sorting versions on the mirror (clock went back) → prune keeps the id LATEST names · restore from the mirror works', () => {
    const vdir = join(remote, '.elanous-cred-vault/cred');
    for (let i = 0; i < 7; i++) {
      const d = join(vdir, `29991231-23595${i}-aaaaaa`);
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, 'bundle.tar.zst.age'), 'old');
      writeFileSync(join(d, 'MANIFEST.json'), '{"files":[]}');
    }
    bump('m5');
    try {
    const r = run('cred-snapshot.sh', ['--class', 'cred', '--no-upload', '--force'], env);
    expect(r.code).toBe(0);
    const id = r.last.results[0].id as string;
    expect(readFileSync(join(vdir, 'LATEST'), 'utf8').trim()).toBe(id);
    expect(existsSync(join(vdir, id, 'bundle.tar.zst.age'))).toBe(true); // sorts below the seven → the old prune deleted it
    const target = mk('dr-cred-target-');
    const back = run('cred-restore.sh', ['--home', target, '--class', 'cred', '--source', 'mirror:stub-mirror', '--identity', `file:${join(state, 'hq.key')}`], env);
    expect(back.code).toBe(0);
    expect(back.last.restored).toBe(true);
    expect(readFileSync(join(target, '.config/gh/hosts.yml'), 'utf8')).toContain(`${CANARY}-m5`);
    } finally {
      for (let i = 0; i < 7; i++) rmSync(join(vdir, `29991231-23595${i}-aaaaaa`), { recursive: true, force: true });
    }
  });

  test('A1 two snapshots in the same minute + MANIFEST upload failing → distinct ids · GCS ⊕ mirror LATEST and the bundle it names stay as before', () => {
    const gcs = mk('dr-cred-gcs-');
    const genv = { ...env, STUB_GCS: gcs, CRED_BUCKETS: 'gs://b-a1' };
    bump('a1-first');
    const first = run('cred-snapshot.sh', ['--class', 'cred', '--force'], genv);
    expect(first.code).toBe(0);
    const id1 = first.last.results[0].id as string;
    expect(id1).toMatch(/^\d{8}-\d{6}-[0-9a-f]{6}$/);
    const gBundle = join(gcs, 'b-a1/cred', id1, 'bundle.tar.zst.age');
    const mBundle = join(remote, '.elanous-cred-vault/cred', id1, 'bundle.tar.zst.age');
    const g1 = readFileSync(gBundle); const m1 = readFileSync(mBundle);
    bump('a1-second');
    const second = run('cred-snapshot.sh', ['--class', 'cred', '--force'], { ...genv, STUB_GCS_FAIL_MATCH: 'MANIFEST.json', STUB_SSH_FAIL_MATCH: 'MANIFEST.json.tmp' });
    expect(second.code).not.toBe(0);
    const id2 = second.last.results[0].id as string;
    expect(id2).not.toBe(id1);
    expect(JSON.parse(readFileSync(join(gcs, 'b-a1/cred/LATEST.json'), 'utf8')).id).toBe(id1);
    expect(readFileSync(join(remote, '.elanous-cred-vault/cred/LATEST'), 'utf8').trim()).toBe(id1);
    expect(readFileSync(gBundle).equals(g1)).toBe(true);
    expect(readFileSync(mBundle).equals(m1)).toBe(true);
    expect(readFileSync(join(gcs, 'b-a1/cred', id1, 'MANIFEST.json'), 'utf8')).toContain(id1);
  });
});

describe.skipIf(!tools)('POST-LAND-CORE-45959 30-minute sync is wired to the trigger registry (cred-vault-sync)', () => {
  const ROOT = process.cwd();
  const { home, state } = tools ? setup() : { home: '', state: '' };
  const { path } = tools ? stubBin() : { path: '' };
  const remote = tools ? mk('dr-cred-remote-') : '';
  const gcs = tools ? mk('dr-cred-gcs-') : '';
  const log = tools ? join(mk('dr-cred-log-'), 'log') : '';

  test('T0 the trigger declaration registers (owner guardian names it back) and points at cred-watch.sh every 30 min', () => {
    const decl = readTriggerDecl('graphs/triggers/cred-vault-sync.yaml', ROOT);
    expect(decl.graphId).toBe('cred-vault-sync');
    expect(decl.owner).toBe('GUARDIAN');
    expect(decl.supervisor).toBe('guardian');
    expect(decl.scope ?? 'hq').toBe('hq');
    expect(detectorOwnerRefusal(decl, join(ROOT, 'graphs/loop-agents'))).toBeNull();
    expect(readFileSync(join(ROOT, 'graphs/loop-agents/guardian/agent.yaml'), 'utf8')).toContain('graph: cred-vault-sync');
    const minutes = String((decl as { cron?: string }).cron).split(' ')[0]!.split(',').map(Number);
    expect(minutes.length).toBe(2);
    expect(minutes[1]! - minutes[0]!).toBe(30);
    const db = openTriggerRegistry(mk('dr-cred-reg-'));
    const reg = registerTrigger(db, decl);
    expect(reg.created).toBe(true);
    expect(reg.row.stage).toBe('live');
  });

  function fire(extra: Record<string, string> = {}, args = '') {
    const g = readGraphFile(join(ROOT, 'graphs/triggers/cred-vault-sync.yaml')) as { entry_node: string; nodes: { node_id: string; recipe?: string }[] };
    const recipe = g.nodes.find((n) => n.node_id === g.entry_node)!.recipe!.replace(/^cmd:/, '');
    const recipes = parseYaml(readFileSync(join(ROOT, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { command: string }>;
    const r = spawnSync('bash', ['-c', `${recipes[recipe]!.command} ${args}`], {
      encoding: 'utf8',
      env: { ...process.env, ELANOUS_GRAPH_DIR: join(ROOT, 'graphs/triggers'), HOME: home, CRED_STATE_DIR: state, CRED_NO_KEYCHAIN: '1', PATH: path, STUB_PATH: path,
        STUB_REMOTE_HOME: remote, STUB_GCS: gcs, STUB_LOG: log, CRED_BUCKETS: 'gs://vault-a', CRED_MIRROR_HOST: 'stub-mirror', CRED_MIRROR_RETRY_SEC: '0', ...extra },
    });
    return { code: r.status, out: r.stdout + r.stderr, last: JSON.parse(r.stdout.trim().split('\n').pop() || '{}') };
  }

  test('T1 first boot: the scheduled call refuses without a local manifest (nothing shipped) · only --bootstrap ships · then the schedule runs', () => {
    const refused = fire();
    expect(refused.code).toBe(4);
    expect(refused.last.outcome).toBe('fail');
    expect(refused.last.refused).toBe('no-local-manifest');
    expect(existsSync(join(gcs, 'vault-a'))).toBe(false);
    expect(existsSync(join(remote, '.elanous-cred-vault'))).toBe(false);
    const boot = fire({}, '--bootstrap');
    expect(boot.code).toBe(0);
    expect(boot.last.outcome).toBe('ok');
    expect(existsSync(join(state, 'cred-state/last-cred.manifest.json'))).toBe(true);
    writeFileSync(join(home, '.config/gh/hosts.yml'), `github.com:\n  oauth_token: ${CANARY}-t1\n`);
    const r = fire();
    expect(r.code).toBe(0);
    expect(r.last.outcome).toBe('ok');
    expect(r.last.cred.results[0].gcs).toBe('ok');
    expect(r.last.cred.results[0].mirror).toBe('ok');
    expect(existsSync(join(gcs, 'vault-a/cred/LATEST.json'))).toBe(true);
    expect(existsSync(join(remote, '.elanous-cred-vault/cred/LATEST'))).toBe(true);
    expect(JSON.parse(readFileSync(join(state, 'cred-state/status.json'), 'utf8')).snapshot_rc).toBe(0);
    expect(r.out).not.toContain(CANARY);
  });

  test('T2 mirror down on a changed bundle → outcome fail · exit≠0 · status alert snapshot-fail · notify sent', () => {
    writeFileSync(join(home, '.config/gh/hosts.yml'), `github.com:\n  oauth_token: ${CANARY}-t2\n`);
    const r = fire({ STUB_SSH_FAIL: '1' });
    expect(r.code).not.toBe(0);
    expect(r.last.outcome).toBe('fail');
    expect(r.last.cred_rc).toBe(8);
    const st = JSON.parse(readFileSync(join(state, 'cred-state/status.json'), 'utf8'));
    expect(st.alerts.map((a: string[]) => a[0])).toContain('snapshot-fail');
    expect(readFileSync(log, 'utf8')).toContain('금고 묶음 동기 실패');
    expect(r.out).not.toContain(CANARY);
  });

  test('T3 next run with the mirror back re-ships (not «unchanged») → outcome ok', () => {
    const r = fire();
    expect(r.code).toBe(0);
    expect(r.last.outcome).toBe('ok');
    expect(r.last.cred.results[0].changed).toBe(true);
  });

  test('B1 new HQ boots with a partial HOME and no (or a broken) local manifest → the schedule refuses · GCS ⊕ mirror LATEST unchanged · reason ⊕ alert', () => {
    const latestGcs = readFileSync(join(gcs, 'vault-a/cred/LATEST.json'), 'utf8');
    const latestMirror = readFileSync(join(remote, '.elanous-cred-vault/cred/LATEST'), 'utf8');
    const st = mk('dr-cred-newhq-');
    for (const f of ['cred-spec.tsv', 'cred-recipient-hq.txt', 'cred-recipient-crown.txt']) copyFileSync(join(state, f), join(st, f));
    const partial = mk('dr-cred-partial-'); // config-only HOME: none of the bundled credentials
    mkdirSync(join(partial, '.claude/skills/x'), { recursive: true });
    writeFileSync(join(partial, '.claude/skills/x/SKILL.md'), 'skill');
    const cases: [string, (() => void) | null][] = [
      ['no-local-manifest', null],
      ['local-manifest-unreadable', () => { mkdirSync(join(st, 'cred-state'), { recursive: true }); writeFileSync(join(st, 'cred-state/last-cred.manifest.json'), '{'); }],
      ['local-manifest-unreadable', () => writeFileSync(join(st, 'cred-state/last-cred.manifest.json'), '{"files":[]}')],
      // host null / "None" / blank = no host — even with CRED_ALLOW_HOST_CHANGE=1 (a flag a DR move may switch on)
      ['local-manifest-unreadable', () => writeFileSync(join(st, 'cred-state/last-cred.manifest.json'), '{"host":null}')],
      ['local-manifest-unreadable', () => writeFileSync(join(st, 'cred-state/last-cred.manifest.json'), '{"host":"None"}')],
      ['local-manifest-unreadable', () => writeFileSync(join(st, 'cred-state/last-cred.manifest.json'), '{"host":"  "}')],
    ];
    for (const [why, prep] of cases) {
      prep?.();
      const r = fire({ CRED_STATE_DIR: st, HOME: partial, CRED_ALLOW_HOST_CHANGE: '1' });
      expect(r.code).toBe(4);
      expect(r.last.outcome).toBe('fail');
      expect(r.last.refused).toBe(why);
      expect(JSON.parse(readFileSync(join(st, 'cred-state/status.json'), 'utf8')).refused).toBe(why);
    }
    expect(existsSync(join(st, 'cred-ledger.tsv'))).toBe(false); // no snapshot ran
    expect(readFileSync(join(gcs, 'vault-a/cred/LATEST.json'), 'utf8')).toBe(latestGcs);
    expect(readFileSync(join(remote, '.elanous-cred-vault/cred/LATEST'), 'utf8')).toBe(latestMirror);
    expect(readFileSync(log, 'utf8')).toContain('덮지 않게 거부');
  });

  test('T4 a host that did not make the last bundle skips (outcome none) and ships nothing', () => {
    const st = mk('dr-cred-other-');
    for (const f of ['cred-spec.tsv', 'cred-recipient-hq.txt', 'cred-recipient-crown.txt']) copyFileSync(join(state, f), join(st, f));
    mkdirSync(join(st, 'cred-state'), { recursive: true });
    writeFileSync(join(st, 'cred-state/last-cred.manifest.json'), JSON.stringify({ host: `not-${hostname().split('.')[0]}` }));
    const r = fire({ CRED_STATE_DIR: st });
    expect(r.code).toBe(0);
    expect(r.last.outcome).toBe('none');
    expect(r.last.skipped).toBe('host-changed');
    expect(existsSync(join(st, 'cred-ledger.tsv'))).toBe(false);
    expect(JSON.parse(readFileSync(join(st, 'cred-state/status.json'), 'utf8')).skipped).toBe('host-changed');
    const none = fire({ CRED_STATE_DIR: mk('dr-cred-unset-') });
    expect(none.last.outcome).toBe('none');
    expect(none.last.skipped).toBe('not-configured');
  });
});
