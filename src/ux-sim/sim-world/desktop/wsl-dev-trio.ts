import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadWinNativeNodePolicy } from '../../../platform/win-node-install.js';
import { buildOnboardingReport } from '../../../cli/doctor-onboarding.js';
import type { SimWorldScenario } from '../types.js';

const checkout = join(import.meta.dir, '../../../..');
// Load complete PowerShell functions without running the Windows bootstrap (UAC, restart, etc.).
// Run and Bash still encode and launch the real stage through the wsl.exe boundary.
const runStage = String.raw`
$ErrorActionPreference = 'Stop'
$errors = $null
$kit = [System.Management.Automation.Language.Parser]::ParseFile($env:KIT, [ref]$null, [ref]$errors)
if ($errors) { throw $errors[0] }
$names = 'Log','Say','Step','Short','Run','Bash','Invoke-WslBaseTools'
foreach ($fn in $kit.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -in $names }, $true)) {
  . ([scriptblock]::Create($fn.Extent.Text))
}
$kitUrl = "$env:REPO/scripts/windows-setup.ps1"
$stateDir = $env:HOME
$logPath = Join-Path $stateDir 'setup.log'
$distro = $env:WSL_DISTRO_NAME
$linuxUser = 'user'
Invoke-WslBaseTools
`;

// Only OS processes are doubles. No host package manager, PATH tools or network are reachable.
function ubuntu(home: string, fault: string) {
  const bin = join(home, 'bin');
  mkdirSync(bin, { recursive: true });
  for (const tool of ['awk', 'base64', 'bash', 'cat', 'chmod', 'cp', 'grep', 'head', 'mkdir', 'mktemp', 'rm', 'sh', 'sort', 'tr']) {
    symlinkSync(existsSync('/bin/' + tool) ? '/bin/' + tool : '/usr/bin/' + tool, join(bin, tool));
  }
  function fake(name: string, body: string) {
    // ps1-encoding: not-ps1 fixture POSIX command executable
    writeFileSync(join(bin, name), '#!/bin/sh\nset -eu\n' + body + '\n', { mode: 0o755 });
  }
  fake('id', 'if [ "$WSL_USER" = root ]; then echo 0; else echo 1000; fi');
  fake('install', `
[ "$WSL_USER" = root ] && [ "$*" = "-m 755 /dev/stdin /usr/local/bin/elanous-wsl-base-tools" ] || exit 1
cat > "$BIN/elanous-wsl-base-tools"
chmod +x "$BIN/elanous-wsl-base-tools"`);
  fake('wsl.exe', `
echo "$*" >> "$HOME/wsl"
[ "$1 $2 $3 $5" = "-d Ubuntu -u --exec" ]
export WSL_USER="$4"
shift 5
case "$1" in
  bash) exec "$@" ;;
  /usr/local/bin/elanous-wsl-base-tools) [ "$WSL_USER" = root ]; shift; exec "$BIN/elanous-wsl-base-tools" "$@" ;;
  *) exit 1 ;;
esac`);
  fake('sudo', 'echo denied > "$HOME/sudo"; exit 1');
  fake('apt-cache', '[ -f "$HOME/source" ] && echo "nodejs | 26.15.0 | source"');
  fake('apt-get', `
echo "$WSL_USER $*" >> "$HOME/apt"
case "$*" in download*) ;; *) [ "$WSL_USER" = root ] ;; esac
[ "$FAULT" != apt ] || exit 1
case "$*" in
  *build-essential*pkg-config*) cp "$BIN/probe" "$BIN/cc"; cp "$BIN/probe" "$BIN/pkg-config" ;;
  *install*nodejs) [ -f "$HOME/source" ]; cp "$BIN/current" "$BIN/node" ;;
  "download nodejs=26.*") [ -f "$HOME/source" ]; echo deb > nodejs_fixture.deb ;;
esac`);
  fake('dpkg-deb', 'mkdir -p "$3/usr/bin"; cp "$BIN/current" "$3/usr/bin/node"');
  fake('current', 'echo v26.15.0');
  fake('probe', 'echo installed');
  fake('python3', 'echo Python 3.10.0');
  if (fault === 'old') fake('node', 'echo v25.0.0');
  fake('curl', `
echo "$2" >> "$HOME/requests"
case "$2" in
  "$REPO"/.python-version|"$REPO"/graphs/policies/*.yaml) cat "$2" ;;
  https://deb.nodesource.com/setup_26.x) echo 'echo configured > "$HOME/source"' ;;
  https://astral.sh/uv/install.sh) [ "$FAULT" != uv ] || exit 1; echo 'cp "$BIN/uv-fixture" "$BIN/uv"' ;;
  https://sh.rustup.rs) [ "$FAULT" != rust ] || exit 1; cat "$BIN/rust-installer" ;;
  *) exit 1 ;;
esac`);
  fake('uv-fixture', `
case "$*" in
  "python install 3.12.12") echo pin > "$HOME/pin" ;;
  "venv --managed-python --python 3.12.12 --seed "*)
    [ -f "$HOME/pin" ]; mkdir -p "$6/bin"; cp "$BIN/managed" "$6/bin/python" ;;
  *) exit 1 ;;
esac`);
  fake('managed', 'echo Python 3.12.12');
  fake('rust-installer', `
[ "$*" = "-y --default-toolchain stable --profile minimal --no-modify-path" ]
mkdir -p "$HOME/.cargo/bin"
for cmd in rustc cargo rustup; do cp "$BIN/$cmd-fixture" "$HOME/.cargo/bin/$cmd"; done`);
  fake('rustup-fixture', 'echo stable-x86_64-unknown-linux-gnu');
  fake('rustc-fixture', 'echo rustc 1.100.1');
  fake('cargo-fixture', 'echo cargo 1.100.1');

  // NODE_ENV: the repo's ProcessEnv (types/next-process-env-mirror.d.ts) requires it — a scene env literal states it
  const env = { NODE_ENV: 'test' as const, HOME: home, BIN: bin, PATH: bin, REPO: checkout, FAULT: fault, TMPDIR: home, LANG: 'ko',
    WSL_USER: 'user', WSL_DISTRO_NAME: 'Ubuntu', KIT: join(checkout, 'scripts/windows-setup.ps1') };
  function bash(body: string, expectedCode = 0) {
    const result = spawnSync('/bin/bash', [], { input: body, env, cwd: home, encoding: 'utf8' });
    assert.equal(result.status, expectedCode, result.stderr || result.stdout);
    return result.stdout.trim();
  }
  function install() {
    const pwsh = Bun.which('pwsh');
    assert.ok(pwsh, 'unreachable: run() returns unmeasured without pwsh');
    const result = spawnSync(pwsh, ['-NoProfile', '-NonInteractive', '-Command', runStage],
      { env, cwd: home, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(readFileSync(join(home, 'wsl'), 'utf8'), /^-d Ubuntu -u root --exec bash -c .*\n-d Ubuntu -u user --exec bash -c /);
    return result.stdout.trim().split('\n').at(-1) ?? '';
  }
  function doctor() {
    const PATH = bash('. "$HOME/.profile"; echo "$PATH"');
    return buildOnboardingReport({
      platform: 'linux', home, env: { ...env, PATH }, exists: existsSync, toolchainRoot: checkout,
      procVersion: () => 'Linux microsoft-standard-WSL2',
      run(cmd, args) {
        const r = spawnSync(cmd, args, { env: { ...env, PATH }, cwd: home, encoding: 'utf8' });
        return r.error ? null : { code: r.status ?? 1, stdout: r.stdout };
      },
    }, { tools: [], pathDirs: [] });
  }
  return { install, doctor, bash };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WSL-DEV-TRIO',
  title: 'Ubuntu base tools and onboarding doctor agree after install, retries and individual failures',
  async run(ctx) {
    // OP 12-17 18:0x (결정 B): the kit stage is PowerShell. A runner without one cannot measure it — no outcome = UNMEASURED
    // (never green · fail closed), with the reason on the record. pwsh on a POSIX runner is a parser/executor only; the Windows
    // PowerShell 5.1 ⊕ real WSL proof is the Skydive real-machine receipt (doneProof), not this scene.
    if (!Bun.which('pwsh')) {
      ctx.recorder.event('wsl-dev-trio.unmeasured', { reason: 'no PowerShell on this runner — windows-setup.ps1 Invoke-WslBaseTools not executed' });
      return undefined as never;
    }
    const policy = loadWinNativeNodePolicy(join(checkout, 'graphs/policies/subscription-sign-in.yaml'));
    assert.equal(policy.minMajor, 26);
    const root = mkdtempSync(join(tmpdir(), 'wsl-trio-'));
    try {
      for (const fault of ['clean', 'old', 'rust', 'apt', 'uv']) {
        const home = join(root, fault);
        const { install, doctor, bash } = ubuntu(home, fault);
        const summary = install();
        assert.ok(!existsSync(join(home, 'sudo')));
        const report = doctor();
        const expected = fault === 'rust' ? ['rust'] : fault === 'apt' ? ['node', 'rust'] : fault === 'uv' ? ['python'] : [];
        assert.deepEqual(report.tools.map(t => t.tool), ['python', 'node', 'rust']);
        assert.deepEqual(report.env.filter(e => e.id === 'native-ready').map(e => e.status), ['info']);
        for (const t of report.tools) {
          assert.equal(t.status, expected.includes(t.tool) ? 'fixable' : 'ok', JSON.stringify({ fault, summary, t }));
          if (t.status === 'fixable') assert.equal(t.fix, '/usr/local/bin/elanous-wsl-base-tools');
        }
        if (fault === 'rust') {
          assert.match(summary, /python 3\.12\.12 ok - node v26\.15\.0 ok - rust missing rustup.*failed/);
          const aptBefore = readFileSync(join(home, 'apt'), 'utf8');
          assert.equal(bash('FAULT=clean elanous-wsl-base-tools').split('\n').at(-1), 'python 3.12.12 ok - node v26.15.0 ok - rust 1.100.1 ok');
          assert.equal(readFileSync(join(home, 'wsl'), 'utf8').trim().split('\n').at(-1),
            '-d Ubuntu -u root --exec /usr/local/bin/elanous-wsl-base-tools');
          assert.match(readFileSync(join(home, 'apt'), 'utf8').slice(aptBefore.length), /^root .*update .*\nroot .*build-essential.*pkg-config/);
          assert.equal(doctor().tools.find(t => t.tool === 'rust')?.status, 'ok');
        }
        if (!expected.length) {
          assert.equal(summary, 'python 3.12.12 ok - node v26.15.0 ok - rust 1.100.1 ok');
          assert.equal(install(), summary);
          assert.equal(bash('grep -c nodesource requests'), '1');
          assert.equal(bash('grep -c "elanous/python/venv/bin" .profile'), '1');
          assert.equal(bash('python3 -V'), 'Python 3.10.0');
          if (fault === 'old') {
            assert.equal(bash('node -v'), 'v25.0.0');
            bash('cp "$BIN/node" .local/share/elanous/node/usr/bin/node; cp "$BIN/python3" .local/share/elanous/python/venv/bin/python');
            // ps1-encoding: not-ps1 fixture rustc POSIX executable
            writeFileSync(join(home, '.cargo/bin/rustc'), '#!/bin/sh\necho rustc 1.80.0\n');
            assert.deepEqual(doctor().tools.map(t => t.status), ['fixable', 'fixable', 'fixable']);
          }
        }
        ctx.recorder.event('wsl.dev.trio', { fault, summary, rows: report.tools.map(t => t.status) });
      }
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
