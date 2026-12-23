import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GATE_REMOTE_DEFAULTS, runOnRemote, type GateRemoteRunner, type SshResult } from './gate-remote.js';
import { runTrainGateOnHost, trainGateOnHost, type TrainGateObservation } from './train-gate-remote.js';
import { computeReceiptKey, GATE_RECEIPT_SCHEMA, loadGateReceipts, type GateReceiptIdentity } from './gate-receipt-registry.js';

// Every remote call goes through an injected fake — no test reaches a real host.
const COMMIT = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const MAIN = 'd'.repeat(40);
const settings = { ...GATE_REMOTE_DEFAULTS, candidates: () => ['msb1'], slotWaitSeconds: 0 };
const RAN = (rc: number): SshResult => ({ rc: 0, stdout: 'out\n', stderr: `\n__GATE_REMOTE_RC=${rc}\n` });
const BUSY: SshResult = { rc: 98, stdout: '', stderr: '__GATE_REMOTE_BUSY\n' };

function fakeRunner(opts: { dirty?: boolean; ssh?: SshResult; diff?: string; missingTest?: string; symlinkTest?: string } = {}): GateRemoteRunner & { calls: string[][]; scripts: string[] } {
  const calls: string[][] = [];
  const scripts: string[] = [];
  return {
    calls, scripts,
    local(cmd, args) {
      calls.push([cmd, ...args]);
      if (cmd !== 'git') return { rc: 127, stdout: '', stderr: 'not git' };
      if (args[0] === 'status') return { rc: 0, stdout: opts.dirty ? ' M src/x.ts\n' : '', stderr: '' };
      if (args[0] === 'cat-file') return opts.missingTest && args.at(-1)?.endsWith(`:${opts.missingTest}`)
        ? { rc: 1, stdout: '', stderr: 'missing' } : { rc: 0, stdout: 'commit\n', stderr: '' };
      if (args[0] === 'ls-tree') return { rc: 0, stdout: `${opts.symlinkTest === args.at(-1) ? '120000' : '100644'} blob ${'f'.repeat(40)}\t${args.at(-1)}\0`, stderr: '' };
      if (args[0] === 'diff') return { rc: 0, stdout: opts.diff ?? '', stderr: '' };
      if (args[0] === 'rev-parse') {
        const ref = args.at(-1)!.replace('^{commit}', '');
        return { rc: 0, stdout: `${ref === 'HEAD' ? 'c'.repeat(40) : ref === 'origin/main' ? MAIN : ref}\n`, stderr: '' };
      }
      return { rc: 0, stdout: '', stderr: '' };
    },
    ssh(_host, script) { scripts.push(script); return opts.ssh ?? RAN(0); },
  };
}

const HEAVY = ['tsc', 'bun test', 'test:deterministic', 'nexus', 'ci-typecheck-changed'];
const localText = (runner: { calls: string[][] }) => runner.calls.map((call) => call.join(' '));

describe('runTrainGateOnHost', () => {
  test('scenario importer test is added on the remote host; stale scenario is unmeasured without execution', async () => {
    const scenario = { version: 1, baseSha: BASE, headSha: COMMIT, changedFiles: ['src/a.ts'], selectedTests: [{ path: 'test/importer.test.ts', reasons: ['import'] }], coverage: { status: 'measured', unmeasured: [], reach: [{ path: 'src/a.ts', changed: [], import: ['test/importer.test.ts'], spawn: [], unmeasured: [] }] } };
    const runner = fakeRunner();
    const input = { repo: '/r', commit: COMMIT, baseSha: BASE, changedFiles: ['src/a.ts'], settings, scenario };
    expect((await runTrainGateOnHost(input, runner, { observe: () => {} })).outcome).toBe('pass');
    expect(runner.scripts[0]).toContain('test/importer.test.ts');
    const dir = mkdtempSync(join(tmpdir(), 'train-scenario-'));
    try {
      const scenarioFile = join(dir, 'scenario.json');
      writeFileSync(scenarioFile, JSON.stringify(scenario));
      const fromFile = fakeRunner();
      expect((await runTrainGateOnHost({ ...input, scenario: undefined, scenarioFile }, fromFile, { observe: () => {} })).outcome).toBe('pass');
      expect(fromFile.scripts[0]).toContain('test/importer.test.ts');
    } finally { rmSync(dir, { recursive: true, force: true }); }
    const stale = fakeRunner();
    expect((await runTrainGateOnHost({ ...input, scenario: { ...scenario, headSha: MAIN } }, stale, { observe: () => {} })).outcome).toBe('unmeasured');
    expect(stale.scripts).toHaveLength(0);
    const missing = fakeRunner({ missingTest: 'test/importer.test.ts' });
    const absent = await runTrainGateOnHost(input, missing, { observe: () => {} });
    expect(absent).toMatchObject({ outcome: 'unmeasured', reason: 'selected test missing at head: test/importer.test.ts' });
    expect(missing.scripts).toHaveLength(0);
    const symlink = fakeRunner({ symlinkTest: 'test/importer.test.ts' });
    expect(await runTrainGateOnHost(input, symlink, { observe: () => {} })).toMatchObject({ outcome: 'unmeasured', reason: 'selected test is not a regular file at head: test/importer.test.ts' });
    expect(symlink.scripts).toHaveLength(0);
    const incomplete = fakeRunner();
    expect((await runTrainGateOnHost({ ...input, scenario: { ...scenario, coverage: { ...scenario.coverage, reach: [] } } }, incomplete, { observe: () => {} })).outcome).toBe('unmeasured');
    expect(incomplete.scripts).toHaveLength(0);
  });
  test('rc 0 on the host is pass; heavy steps run only in the ssh script, never locally', async () => {
    const runner = fakeRunner();
    const observed: TrainGateObservation[] = [];
    const result = await runTrainGateOnHost({ repo: '/r', commit: COMMIT, baseSha: BASE, changedFiles: ['src/a.ts', 'src/a.test.ts'], settings }, runner, { observe: (e) => observed.push(e) });
    expect(result).toMatchObject({ outcome: 'pass', host: 'msb1', rc: 0 });
    for (const line of localText(runner)) for (const heavy of HEAVY) expect(line).not.toContain(heavy);
    expect(runner.calls.every((call) => call[0] === 'git')).toBe(true);
    expect(runner.scripts).toHaveLength(1);
    const script = runner.scripts[0]!;
    expect(script).toContain('src/self-implement/train-gate-receipt.ts');
    expect(script).toContain(`"commit":"${COMMIT}"`);
    expect(script).toContain(`"baseSha":"${BASE}"`);
    expect(script).toContain('"changedFiles":["src/a.ts","src/a.test.ts"]');
    expect(script).toContain(`git checkout -q --detach ${COMMIT}`);
    expect(observed).toEqual([expect.objectContaining({ host: 'msb1', commit: COMMIT, baseSha: BASE, outcome: 'pass', rc: 0, changedFiles: 2 })]);
  });

  test('train receipts round-trip through the remote scratch payload into the shared git registry', async () => {
    const registryRoot = mkdtempSync(join(tmpdir(), 'train-gate-shared-receipts-'));
    try {
      const runner = fakeRunner();
      const fallback = runner.local.bind(runner);
      runner.local = (cmd, args, cwd, options) => args[0] === 'rev-parse' && args[1] === '--path-format=absolute'
        ? { rc: 0, stdout: `${registryRoot}\n`, stderr: '' }
        : fallback(cmd, args, cwd, options);
      const identity: GateReceiptIdentity = {
        headCommit: COMMIT,
        baseCommit: BASE,
        bunVersion: '1.4.2',
        lockfileHash: 'absent',
        radiusFiles: ['src/a.test.ts'],
        checks: ['train:changed-file-typecheck', 'train:deterministic-tests', 'train:pwa-build'],
        envFingerprint: 'e'.repeat(64),
      };
      const receipt = {
        ...identity,
        schema: GATE_RECEIPT_SCHEMA,
        key: computeReceiptKey(identity, 'passed'),
        verdict: 'passed' as const,
        savedAt: '2026-10-29T00:00:00.000Z',
      };
      const encoded = Buffer.from(JSON.stringify({ [receipt.key]: receipt })).toString('base64');
      runner.ssh = (_host, script) => {
        runner.scripts.push(script);
        return { rc: 0, stdout: `gate output\n__GATE_RECEIPTS__${encoded}\n`, stderr: `\n__GATE_REMOTE_RC=0\n` };
      };

      const result = await runTrainGateOnHost({ repo: '/r', commit: COMMIT, baseSha: BASE, changedFiles: ['src/a.test.ts'], settings }, runner, { observe: () => {} });

      expect(result.outcome, result.reason).toBe('pass');
      expect(runner.scripts[0]).toContain('ELANOUS_GATE_RECEIPT_REGISTRY_PATH');
      expect(runner.scripts[0]).toContain(`cat > "$W/payload-0" <<'__GATE_REMOTE_PAYLOAD_0__' || infra payload\n{}\n__GATE_REMOTE_PAYLOAD_0__`);
      expect(loadGateReceipts(join(registryRoot, 'elanous-host-regate', 'gate-receipts.json'))[receipt.key] as unknown).toEqual(receipt);
    } finally { rmSync(registryRoot, { recursive: true, force: true }); }
  });

  test('a failed remote run cannot merge a returned passed receipt', async () => {
    const registryRoot = mkdtempSync(join(tmpdir(), 'train-gate-failed-receipt-'));
    try {
      const identity: GateReceiptIdentity = {
        headCommit: COMMIT,
        baseCommit: BASE,
        bunVersion: '1.4.2',
        lockfileHash: 'absent',
        radiusFiles: ['src/a.test.ts'],
        checks: ['train:changed-file-typecheck', 'train:deterministic-tests', 'train:pwa-build'],
        envFingerprint: 'e'.repeat(64),
      };
      const receipt = {
        ...identity,
        schema: GATE_RECEIPT_SCHEMA,
        key: computeReceiptKey(identity, 'passed'),
        verdict: 'passed' as const,
        savedAt: '2026-10-29T00:00:00.000Z',
      };
      const encoded = Buffer.from(JSON.stringify({ [receipt.key]: receipt })).toString('base64');
      const runner = fakeRunner({ ssh: {
        rc: 0,
        stdout: `gate output\n__GATE_RECEIPTS__${encoded}\n`,
        stderr: '\n__GATE_REMOTE_RC=1\n',
      } });
      const fallback = runner.local.bind(runner);
      runner.local = (cmd, args, cwd, options) => args[0] === 'rev-parse' && args[1] === '--path-format=absolute'
        ? { rc: 0, stdout: `${registryRoot}\n`, stderr: '' }
        : fallback(cmd, args, cwd, options);

      const result = await runTrainGateOnHost({ repo: '/r', commit: COMMIT, baseSha: BASE, changedFiles: ['src/a.test.ts'], settings }, runner, { observe: () => {} });

      expect(result).toMatchObject({ outcome: 'fail', rc: 1 });
      expect(Object.values(loadGateReceipts(join(registryRoot, 'elanous-host-regate', 'gate-receipts.json'))))
        .toHaveLength(0);
    } finally { rmSync(registryRoot, { recursive: true, force: true }); }
  });

  test('a corrupt local registry is recovered when a passing remote receipt returns', async () => {
    const registryRoot = mkdtempSync(join(tmpdir(), 'train-gate-corrupt-shared-receipt-'));
    try {
      const registryPath = join(registryRoot, 'elanous-host-regate', 'gate-receipts.json');
      mkdirSync(join(registryRoot, 'elanous-host-regate'), { recursive: true });
      writeFileSync(registryPath, '{broken json');
      const identity: GateReceiptIdentity = {
        headCommit: COMMIT,
        baseCommit: BASE,
        bunVersion: '1.4.2',
        lockfileHash: 'absent',
        radiusFiles: ['src/a.test.ts'],
        checks: ['train:changed-file-typecheck', 'train:deterministic-tests', 'train:pwa-build'],
        envFingerprint: 'e'.repeat(64),
      };
      const receipt = {
        ...identity,
        schema: GATE_RECEIPT_SCHEMA,
        key: computeReceiptKey(identity, 'passed'),
        verdict: 'passed' as const,
        savedAt: '2026-10-29T00:00:00.000Z',
      };
      const encoded = Buffer.from(JSON.stringify({ [receipt.key]: receipt })).toString('base64');
      const runner = fakeRunner({ ssh: {
        rc: 0,
        stdout: `gate output\n__GATE_RECEIPTS__${encoded}\n`,
        stderr: '\n__GATE_REMOTE_RC=0\n',
      } });
      const fallback = runner.local.bind(runner);
      runner.local = (cmd, args, cwd, options) => args[0] === 'rev-parse' && args[1] === '--path-format=absolute'
        ? { rc: 0, stdout: `${registryRoot}\n`, stderr: '' }
        : fallback(cmd, args, cwd, options);

      const result = await runTrainGateOnHost({ repo: '/r', commit: COMMIT, baseSha: BASE, changedFiles: ['src/a.test.ts'], settings }, runner, { observe: () => {} });

      expect(result).toMatchObject({ outcome: 'pass', rc: 0 });
      expect(loadGateReceipts(registryPath)[receipt.key] as unknown).toEqual(receipt);
    } finally { rmSync(registryRoot, { recursive: true, force: true }); }
  });

  test('a tool rc != 0 is fail', async () => {
    const result = await runTrainGateOnHost({ repo: '/r', commit: COMMIT, baseSha: BASE, changedFiles: ['src/a.ts'], settings }, fakeRunner({ ssh: RAN(1) }), { observe: () => {} });
    expect(result).toMatchObject({ outcome: 'fail', rc: 1 });
  });

  test('a host that stays busy is unmeasured and nothing but git runs locally', async () => {
    const runner = fakeRunner({ ssh: BUSY });
    const result = await runTrainGateOnHost({ repo: '/r', commit: COMMIT, baseSha: BASE, changedFiles: ['src/a.ts'], settings }, runner, { observe: () => {}, sleep: async () => {} });
    expect(result.outcome).toBe('unmeasured');
    expect(result.reason).toContain('host-busy');
    expect(runner.calls.every((call) => call[0] === 'git')).toBe(true);
    for (const line of localText(runner)) for (const heavy of HEAVY) expect(line).not.toContain(heavy);
  });

  test('busy waits within slotWaitSeconds and retries', async () => {
    let n = 0;
    const base = fakeRunner();
    const runner: GateRemoteRunner = { ...base, ssh: (h, s, t) => (n++ === 0 ? BUSY : base.ssh(h, s, t)) };
    let clock = 0;
    const result = await runTrainGateOnHost({ repo: '/r', commit: COMMIT, baseSha: BASE, changedFiles: [], settings: { ...settings, slotWaitSeconds: 60 } }, runner,
      { observe: () => {}, now: () => clock, sleep: async (ms) => { clock += ms; } });
    expect(result.outcome).toBe('pass');
    expect(n).toBe(2);
  });

  test('an infra failure is unmeasured with its reason', async () => {
    const result = await runTrainGateOnHost({ repo: '/r', commit: COMMIT, baseSha: BASE, changedFiles: [], settings },
      fakeRunner({ ssh: { rc: 97, stdout: '', stderr: '__GATE_REMOTE_INFRA=clone\n' } }), { observe: () => {} });
    expect(result).toEqual({ outcome: 'unmeasured', host: 'msb1', reason: 'remote-clone' });
  });
});

describe('runOnRemote explicit commit', () => {
  test('a dirty worktree with commit pushes that sha; without commit it stays dirty-tree', () => {
    const runner = fakeRunner({ dirty: true });
    const pinned = runOnRemote({ repo: '/r', host: 'msb1', mirror: '~/m.git', commit: COMMIT, argv: ['x'] }, runner);
    expect(pinned).not.toEqual({ kind: 'infra', reason: 'dirty-tree' });
    expect(pinned).toMatchObject({ kind: 'ran', commit: COMMIT });
    expect(runner.calls.find((call) => call[1] === 'push')!.join(' ')).toContain(COMMIT);
    expect(runOnRemote({ repo: '/r', host: 'msb1', mirror: '~/m.git', argv: ['x'] }, fakeRunner({ dirty: true }))).toEqual({ kind: 'infra', reason: 'dirty-tree' });
  });
});

describe('trainGateOnHost adapter', () => {
  test('diffs locally with git and returns the outcome', async () => {
    const runner = fakeRunner({ diff: 'M\0src/a.ts\0A\0src/a.test.ts\0' });
    const gate = trainGateOnHost({ repo: '/r', baseSha: BASE, settings }, runner, { observe: () => {} });
    expect(await gate(COMMIT, [1, 2])).toBe('pass');
    expect(runner.calls[0]).toEqual(['git', 'diff', '--name-status', '-z', BASE, COMMIT]);
    expect(runner.scripts[0]).toContain('"changedFiles":["src/a.ts","src/a.test.ts"]');
  });
  test('a deleted test file reaches tsc/PWA but is never run as a test (review must-fix)', async () => {
    const runner = fakeRunner({ diff: 'D\0src/gone.test.ts\0M\0src/a.ts\0R100\0src/old.test.ts\0src/new.test.ts\0' });
    const gate = trainGateOnHost({ repo: '/r', baseSha: BASE, settings }, runner, { observe: () => {} });
    expect(await gate(COMMIT, [1])).toBe('pass');
    const script = runner.scripts[0]!;
    expect(script).toContain('train-gate-receipt.ts');
    expect(script).toContain('"changedFiles":["src/gone.test.ts","src/a.ts","src/old.test.ts","src/new.test.ts"]');
    expect(script).toContain('"deletedFiles":["src/gone.test.ts","src/old.test.ts"]');
  });
  test('a throwing local git is «unmeasured», not a rejected promise, and is observed (review must-fix)', async () => {
    const runner = fakeRunner({});
    runner.local = () => { throw new Error('spawn git ENOENT'); };
    const observed: unknown[] = [];
    const gate = trainGateOnHost({ repo: '/r', baseSha: BASE, settings }, runner, { observe: (entry) => { observed.push(entry); } });
    expect(await gate(COMMIT, [1])).toBe('unmeasured');
    expect(observed).toEqual([expect.objectContaining({ outcome: 'unmeasured', reason: expect.stringContaining('prepare-failed') })]);
  });
});

describe('gate host pin', () => {
  test('a configured host other than msb1 is «unmeasured» and never runs remotely (review must-fix)', async () => {
    const runner = fakeRunner({});
    const result = await runTrainGateOnHost({ repo: '/r', commit: COMMIT, baseSha: BASE, changedFiles: ['src/a.ts'], settings: { ...settings, host: 'minih' } }, runner, { observe: () => {} });
    expect(result.outcome).toBe('unmeasured');
    expect(result.reason).toContain('host-not-gate-host');
    expect(runner.scripts).toHaveLength(0);
  });

  test('a killed remote run (exit 137 or 143) is «unmeasured», never fail', async () => {
    for (const rc of [137, 143]) {
      const runner = fakeRunner({ ssh: RAN(rc) });
      const result = await runTrainGateOnHost({ repo: '/r', commit: COMMIT, baseSha: BASE, changedFiles: ['src/a.ts'], settings }, runner, { observe: () => {} });
      expect(result.outcome).toBe('unmeasured');
      expect(result.reason).toContain(`exit ${rc}`);
    }
  });
});
