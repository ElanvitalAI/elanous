// WIN-NATIVE-LIVE-SWEEP — real Windows native live-sweep probe driver exercised on win32 OS-boundary seams:
//   WIN-NATIVE-LIVE-SWEEP        seven capability rows (caps · vault-dpapi · path-bridge · self-update · mingit · plugin · logon)
//                                emit literal PASS/FAIL/SKIP lines + SUMMARY line; receipt parser replays the literal format;
//                                PowerShell wrapper contract verified statically (no host PowerShell required).
//   WIN-NATIVE-LIVE-SWEEP-EDGES  missing tools (pwsh 7 · Git) → SKIP(reason) while other rows continue; one failing row does not
//                                halt subsequent rows; zero secrets/tokens/usernames in output; zero logon Task Scheduler writes;
//                                isolated temp folder removed after run; pre-existing kit/check.json untouched.
import { parse, stringify } from 'yaml';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import {
  PROBE_ROWS,
  formatProbeLine,
  parseReceiptLines,
  runProbeRow,
  runProbeSweep,
  type ProbeDeps,
} from '../../../../scripts/win/native-live-probe.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import type { Dpapi } from '../../../platform/dpapi.js';
import type { SimWorldScenario } from '../types.js';

const winLocalAppData = 'C:\\Users\\probe-user\\AppData\\Local';
const winApps = `${winLocalAppData}\\Microsoft\\WindowsApps`;
const storePwsh = `${winApps}\\pwsh.exe`;
const winSystem = 'C:\\WINDOWS\\System32';
const winPs51 = `${winSystem}\\WindowsPowerShell\\v1.0\\powershell.exe`;
const winGitBash = 'C:\\Program Files\\Git\\bin\\bash.exe';
const winGitExe = 'C:\\Program Files\\Git\\cmd\\git.exe';
const bundledGitRoot = 'C:\\App\\resources\\mingit';
const bundledGitExe = `${bundledGitRoot}\\cmd\\git.exe`;
const bundledShExe = `${bundledGitRoot}\\usr\\bin\\sh.exe`;

const capsLedgerPath = fileURLToPath(new URL('../../../../graphs/policies/desktop-win-native-caps.yaml', import.meta.url));

type CapsLedger = { capabilities: { id: string; status: string }[] };

function expectedCapsRow(path: string): string {
  const { capabilities }: CapsLedger = parse(readFileSync(path, 'utf8'));
  const ids = capabilities.filter((row) => row.status === 'needs-wsl').map((row) => row.id);
  return `PASS caps (rows=${capabilities.length} needs-wsl=${ids.join(',') || 'none'})`;
}

async function verifyCapsChange(root: string): Promise<void> {
  const ledger: CapsLedger = parse(readFileSync(capsLedgerPath, 'utf8'));
  const copy = join(root, 'caps.yaml');
  // Keep the transition testable even after the last WSL requirement is lifted.
  const unlocked = ledger.capabilities.find((row) => row.status === 'needs-wsl') ?? ledger.capabilities[0];
  unlocked.status = 'needs-wsl';
  // ps1-encoding: not-ps1 ledger fixture copy
  writeFileSync(copy, stringify(ledger));
  const before = expectedCapsRow(copy);
  unlocked.status = 'ok';
  // ps1-encoding: not-ps1 updated ledger fixture
  writeFileSync(copy, stringify(ledger));
  const actual = await runProbeRow('caps', { ...win32Fixture(), capsLedgerPath: copy });
  assert.equal(actual.status, 'PASS');
  const after = expectedCapsRow(copy);
  assert.equal(formatProbeLine(actual), after);
  assert.notEqual(after, before);
}

// elangram(Win11 25H2) 실기 영수 12-15 head 64683763 · PROBE_RC=0
const LIVE_RECEIPT_EXPECTED_ROWS = [
  expectedCapsRow(capsLedgerPath),
  'PASS vault-dpapi (envelope=dpapi:v1 hash=match deleted=true)',
  'PASS path-bridge (native=win32 wsl=mnt unc=rejected shell=pwsh)',
  'PASS self-update (dry-run version=0.0.0-probe shell=pwsh writes=0)',
  'PASS mingit (source=system sh=ok)',
  'PASS plugin (installed=1 menu=1 removed=1 remaining=0)',
  'PASS logon (dry-run task=ElanousNexus trigger=ONLOGON run-level=LIMITED registered=0)',
  'SUMMARY pass=7 fail=0 skip=0',
] as const;

function safeTmpBase(): string {
  return isInsideOpsRoot(tmpdir()) || tmpdir().split(sep).includes('.elanous') ? join(sep, 'tmp') : tmpdir();
}

// The simulator can redirect HOME while leaving TMPDIR under a symlinked operational
// tree. Give the real sweep a safe OS temp base and let it own and remove its folder.
async function sweepWithSafeTemp(deps: ProbeDeps) {
  const previous = process.env.TMPDIR;
  const base = safeTmpBase();
  if (base !== tmpdir()) process.env.TMPDIR = base;
  try {
    return await runProbeSweep(deps);
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  }
}

function createUserDpapi(tag: number): Dpapi {
  return {
    available: () => true,
    protect: (bytes) => Uint8Array.of(tag, ...bytes.map((b) => b ^ tag)),
    unprotect: (bytes) => {
      if (bytes[0] !== tag) throw new Error('DPAPI profile mismatch');
      return bytes.slice(1).map((b) => b ^ tag);
    },
  };
}

function win32Fixture(opts: {
  hasPwsh?: boolean;
  hasPs51?: boolean;
  hasSystemGit?: boolean;
  hasBundledGit?: boolean;
  extraEnv?: Readonly<Record<string, string | undefined>>;
  dpapi?: Dpapi;
  probeSecret?: string;
  redactValues?: readonly string[];
  onSchtasksAttempt?: (argv: readonly string[]) => void;
} = {}): ProbeDeps {
  const files = new Set<string>();
  const links = new Set<string>();
  if (opts.hasPs51 !== false) files.add(winPs51);
  if (opts.hasPwsh !== false) links.add(storePwsh);
  if (opts.hasSystemGit) {
    files.add(winGitBash);
    files.add(winGitExe);
  }
  if (opts.hasBundledGit) {
    files.add(bundledGitExe);
    files.add(bundledShExe);
  }
  const env: Record<string, string | undefined> = {
    NODE_ENV: 'test',
    SystemRoot: 'C:\\WINDOWS',
    ComSpec: `${winSystem}\\cmd.exe`,
    ProgramFiles: 'C:\\Program Files',
    LOCALAPPDATA: winLocalAppData,
    PATH: [winSystem, winApps].join(';'),
    SHELL: '',
    ELANOUS_GIT_BASH_PATH: '',
    ELANOUS_BUNDLED_GIT_DIR: opts.hasBundledGit ? bundledGitRoot : '',
    ...opts.extraEnv,
  };
  return {
    platform: 'win32',
    env,
    dpapi: opts.dpapi ?? createUserDpapi(0x5a),
    probeSecret: opts.probeSecret,
    redactValues: opts.redactValues,
    onSchtasksAttempt: opts.onSchtasksAttempt,
    shell: {
      platform: 'win32',
      env,
      gitExecPath: () => undefined,
      statSync(path: string) {
        if (links.has(path)) throw Object.assign(new Error('denied'), { code: 'EACCES' });
        return files.has(path) ? { isFile: () => true } : undefined;
      },
      lstatSync: (path: string) => ({ isSymbolicLink: () => links.has(path) }),
      which: (name: string) => {
        const lower = name.toLowerCase();
        if (lower === 'git.exe' && opts.hasSystemGit) return winGitExe;
        if (lower === 'pwsh.exe' && opts.hasPwsh !== false) return storePwsh;
        if (lower === 'powershell.exe' && opts.hasPs51 !== false) return winPs51;
        return null;
      },
    },
  };
}

function readPowerShellWrapper(): string {
  const ps1Path = new URL('../../../../scripts/win/native-live-probe.ps1', import.meta.url);
  return readFileSync(ps1Path, 'utf8');
}

function verifyVerdictPatterns(): void {
  const patterns = Array.from(readPowerShellWrapper().matchAll(/-cmatch\s+"([^"]+)"/g),
    ([, pattern]) => pattern.replace('$([regex]::Escape($row))', 'caps'));
  // Pin the only ranges allowed by the receipt format. A literal '-' must be last
  // so .NET never interprets '+- ' as a descending range.
  assert.deepEqual(patterns.map((pattern) => pattern.match(/\[[^\]]+\]/g)), [
    ['[A-Za-z0-9._:=,/+ -]'],
    ['[A-Za-z0-9._:=,/+ -]'],
  ], 'PowerShell verdict classes must end with a literal hyphen');
  const [success, failure] = patterns.map((pattern) => new RegExp(pattern));
  assert.match('PASS caps (rows=18 needs-wsl=a,b)', success);
  assert.match('SKIP caps (tool missing)', success);
  assert.match('FAIL caps (probe-failed)', failure);
}

function verifyPowerShellWrapperContract(): void {
  const ps1 = readPowerShellWrapper();
  assert.match(ps1, /\[guid\]::NewGuid\(\)/, 'ps1 must allocate an isolated GUID temp dir');
  for (const envKey of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ELANOUS_STATE_DIR', 'ELANOUS_CONFIG_DIR']) {
    assert.ok(ps1.includes(`'${envKey}'`), `ps1 must isolate ${envKey}`);
  }
  assert.ok(ps1.includes("'ELANOUS_STATE_DIR_SOURCE'"), 'ps1 must stamp ELANOUS_STATE_DIR_SOURCE');
  assert.ok(ps1.includes("'NODE_ENV'"), 'ps1 must set NODE_ENV=test');
  assert.ok(ps1.includes('native-live-probe.ts'), 'ps1 must invoke native-live-probe.ts');
  for (const row of PROBE_ROWS) {
    assert.ok(ps1.includes(`'${row}'`), `ps1 must run row ${row}`);
  }
  assert.match(ps1, /SUMMARY pass=\$pass fail=\$fail skip=\$skip/, 'ps1 must print fixed SUMMARY line');
  assert.match(ps1, /finally\s*\{[\s\S]*Remove-Item\s+-LiteralPath\s+\$root\s+-Recurse\s+-Force/, 'ps1 must delete temp dir in finally');
  assert.doesNotMatch(ps1, /\bschtasks\b/i, 'ps1 must never invoke schtasks');
}

// On Linux, an explicitly supplied PowerShell measures the shipped wrapper, not
// Windows capabilities. Windows DPAPI and the HQ machine remain live-only.
function verifyLinuxWrapper(): void {
  const pwsh = process.env.WIN_NATIVE_SWEEP_PWSH;
  if (process.platform !== 'linux' || !pwsh) return;
  const root = mkdtempSync(join(safeTmpBase(), 'win-wrapper-'));
  const bin = join(root, 'bin');
  const temp = join(root, 'temp');
  const home = join(root, 'home');
  const secret = 'SCENE_WRAPPER_SECRET_CANARY_84526';
  const username = 'SCENE_WRAPPER_USER_CANARY_84526';
  try {
    mkdirSync(bin); mkdirSync(temp); mkdirSync(home);
    symlinkSync(process.execPath, join(bin, 'bun.exe'));
    const wrapper = fileURLToPath(new URL('../../../../scripts/win/native-live-probe.ps1', import.meta.url));
    const child = Bun.spawnSync([pwsh, '-NoProfile', '-File', wrapper], {
      cwd: root,
      env: { PATH: `${bin}:${process.env.PATH ?? ''}`, HOME: home, XDG_CACHE_HOME: join(home, 'cache'),
        XDG_CONFIG_HOME: join(home, 'config'), TEMP: temp, TMP: temp, TMPDIR: temp,
        USERNAME: username, SCENE_TOKEN: secret },
      stdout: 'pipe', stderr: 'pipe',
    });
    const output = child.stdout.toString().trim().split(/\r?\n/);
    const expected = [
      'SKIP caps (non-win32)', 'SKIP vault-dpapi (non-win32)', 'SKIP path-bridge (non-win32)',
      'SKIP self-update (non-win32)', 'SKIP mingit (non-win32)',
      'PASS plugin (installed=1 menu=1 removed=1 remaining=0)', 'SKIP logon (non-win32)',
      'SUMMARY pass=1 fail=0 skip=6',
    ];
    assert.equal(child.exitCode, 0, `Wrapper exit is wrong: expected 0, observed ${child.exitCode}.`);
    assert.deepEqual(output, expected, `Wrapper receipt is wrong: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(output)}.`);
    const allOutput = child.stdout.toString() + child.stderr.toString();
    for (const value of [secret, username]) {
      assert.equal(allOutput.includes(value), false, `Wrapper leaked a canary: expected absent, observed present=${allOutput.includes(value)}.`);
    }
    const remaining = readdirSync(temp);
    assert.deepEqual(remaining, [], `Wrapper temp cleanup is wrong: expected empty, observed ${JSON.stringify(remaining)}.`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function verifyDirectRun(root: string): void {
  const cwd = mkdtempSync(join(root, 'checkout-'));
  const temp = mkdtempSync(join(root, 'temp-'));
  const driver = fileURLToPath(new URL('../../../../scripts/win/native-live-probe.ts', import.meta.url));
  const child = Bun.spawnSync([process.execPath, driver, 'plugin'], {
    cwd,
    env: {
      NODE_ENV: 'test', PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root,
      ELANOUS_CONFIG_DIR: root, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', TMPDIR: temp, TMP: temp, TEMP: temp,
    },
    stdout: 'pipe', stderr: 'pipe',
  });
  assert.equal(child.exitCode, 0);
  assert.equal(child.stdout.toString().trim(), LIVE_RECEIPT_EXPECTED_ROWS[5]);
  assert.deepEqual(readdirSync(cwd), [], 'direct run must leave checkout empty');
  assert.deepEqual(readdirSync(temp), [], 'direct run must remove its temporary directory');
}

async function verifyLogonBoundary(): Promise<void> {
  const attempts: string[][] = [];
  const executions: string[][] = [];
  const deps = win32Fixture({ onSchtasksAttempt: (argv) => attempts.push([...argv]) });
  const result = await runProbeRow('logon', {
    ...deps,
    logonControl: {
      dryRun: false,
      runCli: async (argv) => {
        executions.push([...argv]);
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    },
  });
  assert.equal(result.status, 'PASS');
  assert.deepEqual(attempts.map((argv) => argv.slice(0, 6)), [
    ['schtasks', '/Create', '/SC', 'ONLOGON', '/TN', 'ElanousNexus'],
  ]);
  assert.deepEqual(executions, attempts);
}

function verifyInvalidReceipts(): void {
  const [caps, vault, ...rest] = LIVE_RECEIPT_EXPECTED_ROWS;
  assert.throws(() => parseReceiptLines([vault, caps, ...rest]), /unexpected receipt row order/);
  assert.throws(() => parseReceiptLines(['PASS caps missing-parentheses', vault, ...rest]), /malformed receipt row/);
  assert.throws(() => parseReceiptLines([
    ...LIVE_RECEIPT_EXPECTED_ROWS.slice(0, -1), 'SUMMARY pass=6 fail=1 skip=0',
  ]), /SUMMARY counts mismatch/);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-NATIVE-LIVE-SWEEP',
    title: 'Seven Windows native capability probes emit literal verdicts and SUMMARY receipt on win32 seams',
    async run(ctx) {
      verifyPowerShellWrapperContract();
      verifyLinuxWrapper();
      const schtasksCalls: string[][] = [];
      const sweep = await sweepWithSafeTemp(win32Fixture({
        hasPwsh: true,
        hasPs51: true,
        hasSystemGit: true,
        onSchtasksAttempt: (argv) => schtasksCalls.push([...argv]),
      }));
      assert.equal(JSON.stringify(sweep.lines), JSON.stringify([...LIVE_RECEIPT_EXPECTED_ROWS]),
        `Probe receipt differs: expected ${JSON.stringify(LIVE_RECEIPT_EXPECTED_ROWS)}, observed ${JSON.stringify(sweep.lines)}.`);
      assert.deepEqual(sweep.lines, [...LIVE_RECEIPT_EXPECTED_ROWS]);
      assert.equal(sweep.pass, 7);
      assert.equal(sweep.fail, 0);
      assert.equal(sweep.skip, 0);
      assert.equal(sweep.summary, 'SUMMARY pass=7 fail=0 skip=0');
      assert.equal(sweep.tempDirCleaned, true);
      assert.equal(existsSync(sweep.tempDir), false, 'isolated temp dir must be deleted after sweep');
      assert.deepEqual(schtasksCalls, [], 'logon dry-run must never call schtasks');

      // Literal receipt replay check.
      const replayed = parseReceiptLines(sweep.lines);
      const reversedReceipt = [sweep.lines[1]!, sweep.lines[0]!, ...sweep.lines.slice(2)];
      let orderError = '';
      try { parseReceiptLines(reversedReceipt); } catch (error) { orderError = String(error); }
      assert.match(orderError, /unexpected receipt row order/,
        `Receipt order is wrong: expected rejection of vault-dpapi before caps, observed ${JSON.stringify(orderError || 'acceptance')}.`);
      assert.equal(replayed.rows.length, 7);
      assert.deepEqual(replayed.summary, { pass: 7, fail: 0, skip: 0 });
      assert.deepEqual(replayed.rows.map((r) => r.row), [...PROBE_ROWS]);

      ctx.recorder.event('win.native-live-sweep.receipt', {
        pass: sweep.pass,
        fail: sweep.fail,
        skip: sweep.skip,
        rows: sweep.lines.length,
        tempDirCleaned: sweep.tempDirCleaned,
      });
      return { ok: true };
    },
  },
  {
    id: 'WIN-NATIVE-LIVE-SWEEP-EDGES',
    title: 'Missing tools skip cleanly, partial failure continues, secrets/usernames never leak, logon never registers, temp dir deleted',
    async run(ctx) {
      verifyVerdictPatterns();
      // Pre-existing sibling fixture (simulating existing WSL/kit/check.json state) must stay untouched.
      const guardRoot = mkdtempSync(join(safeTmpBase(), 'win-live-sweep-guard-'));
      const checkJsonPath = join(guardRoot, 'check.json');
      const originalCheckJson = JSON.stringify({ wsl: true, kit: 'preserved' });
      // ps1-encoding: not-ps1 restore original check JSON
      writeFileSync(checkJsonPath, originalCheckJson);
      try {
        await verifyCapsChange(guardRoot);
        verifyInvalidReceipts();
        await verifyLogonBoundary();
        verifyDirectRun(guardRoot);
        // Edge 1: missing pwsh 7 + missing powershell + missing Git → SKIP with reason, other rows continue.
        const missingTools = await sweepWithSafeTemp(win32Fixture({
          hasPwsh: false,
          hasPs51: false,
          hasSystemGit: false,
          hasBundledGit: false,
        }));
        assert.deepEqual(missingTools.lines, [
          LIVE_RECEIPT_EXPECTED_ROWS[0],
          'PASS vault-dpapi (envelope=dpapi:v1 hash=match deleted=true)',
          'SKIP path-bridge (needs-user-shell)',
          'SKIP self-update (needs-user-shell)',
          'SKIP mingit (git not found)',
          'PASS plugin (installed=1 menu=1 removed=1 remaining=0)',
          'PASS logon (dry-run task=ElanousNexus trigger=ONLOGON run-level=LIMITED registered=0)',
          'SUMMARY pass=4 fail=0 skip=3',
        ]);
        assert.equal(existsSync(missingTools.tempDir), false);

        // Edge 2: bundled MinGit resolves when system Git is absent, and PS 5.1 fallback works when pwsh 7 is absent.
        const bundledAndPs51 = await sweepWithSafeTemp(win32Fixture({
          hasPwsh: false,
          hasPs51: true,
          hasSystemGit: false,
          hasBundledGit: true,
        }));
        assert.deepEqual(bundledAndPs51.lines, [
          LIVE_RECEIPT_EXPECTED_ROWS[0],
          'PASS vault-dpapi (envelope=dpapi:v1 hash=match deleted=true)',
          'PASS path-bridge (native=win32 wsl=mnt unc=rejected shell=powershell)',
          'PASS self-update (dry-run version=0.0.0-probe shell=powershell writes=0)',
          'PASS mingit (source=bundled sh=ok)',
          'PASS plugin (installed=1 menu=1 removed=1 remaining=0)',
          'PASS logon (dry-run task=ElanousNexus trigger=ONLOGON run-level=LIMITED registered=0)',
          'SUMMARY pass=7 fail=0 skip=0',
        ]);
        assert.equal(existsSync(bundledAndPs51.tempDir), false);

        // Edge 3: one row fails (DPAPI protect throws a message containing canary secret/token/username),
        // subsequent rows still run, zero sensitive values leak, logon writes 0, temp dir is still deleted.
        const canaryUser = 'canary-win-person-987';
        const canaryToken = 'sk-canary-token-xyz987';
        const canarySecret = 'vault-canary-secret-4242';
        const schtasksCalls: string[][] = [];
        const extraCanary = 'private-marker-987';
        const failingDpapi: Dpapi = {
          available: () => true,
          protect: () => {
            throw new Error(`crypt32 ${extraCanary} failed for C:\\Users\\${canaryUser} secret=${canarySecret} token=${canaryToken}`);
          },
          unprotect: () => {
            throw new Error('unexpected unprotect');
          },
        };
        const partialFail = await sweepWithSafeTemp(win32Fixture({
          hasPwsh: true,
          hasPs51: true,
          hasSystemGit: true,
          dpapi: failingDpapi,
          probeSecret: canarySecret,
          redactValues: [extraCanary],
          extraEnv: {
            NODE_ENV: 'test',
            USERNAME: canaryUser,
            USER: canaryUser,
            OPENAI_API_KEY: canaryToken,
          },
          onSchtasksAttempt: (argv) => schtasksCalls.push([...argv]),
        }));
        assert.equal(partialFail.pass, 6);
        assert.equal(partialFail.fail, 1);
        assert.equal(partialFail.skip, 0);
        assert.equal(partialFail.rows[0]?.status, 'PASS');
        assert.equal(partialFail.rows[1]?.row, 'vault-dpapi');
        assert.equal(partialFail.rows[1]?.status, 'FAIL');
        // Subsequent rows after row 1 all continued and passed.
        assert.deepEqual(partialFail.rows.slice(2).map((r) => `${r.status} ${r.row}`), [
          'PASS path-bridge',
          'PASS self-update',
          'PASS mingit',
          'PASS plugin',
          'PASS logon',
        ]);
        assert.equal(partialFail.summary, 'SUMMARY pass=6 fail=1 skip=0');
        assert.equal(existsSync(partialFail.tempDir), false, 'temp dir must be deleted even after row failure');
        assert.deepEqual(schtasksCalls, [], 'logon dry-run must never register a scheduled task');

        const allOutput = partialFail.lines.join('\n');
        assert.equal(allOutput.includes(extraCanary), false);
        assert.equal(allOutput.includes(canaryUser), false, 'username must never appear in probe output');
        assert.equal(allOutput.includes(canaryToken), false, 'token must never appear in probe output');
        assert.equal(allOutput.includes(canarySecret), false, 'secret must never appear in probe output');
        for (const line of partialFail.lines.slice(0, -1)) {
          assert.match(line, /^(PASS|FAIL|SKIP) (caps|vault-dpapi|path-bridge|self-update|mingit|plugin|logon) \([^()\r\n]+\)$/);
        }

        // Verify sibling pre-existing check.json is completely unchanged.
        assert.equal(readFileSync(checkJsonPath, 'utf8'), originalCheckJson);
        ctx.recorder.event('win.native-live-sweep.edges', {
          missingSummary: missingTools.summary,
          bundledSummary: bundledAndPs51.summary,
          partialFailSummary: partialFail.summary,
          leaks: 0,
          schtasksWrites: schtasksCalls.length,
        });
        return { ok: true };
      } finally {
        rmSync(guardRoot, { recursive: true, force: true });
      }
    },
  },
];
