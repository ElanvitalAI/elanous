// HOST-PATH-LITERALS-TO-CFG — the literal gate: a new host home literal fails, comments / tokens / the allowlist pass.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readHostPathBaseline, renderHostPathBaseline, runHostLiteralMetricsGate, runHostPathLiteralGate, scanHostPathSource } from './ci-host-path-literal-gate.js';

const MAC = ['', 'Users', 'joosung'].join('/');
const LINUX = ['', 'home', 'ubuntu'].join('/');

const priorLedger = process.env.RESOURCE_FACTS_LEDGER;
afterEach(() => {
  if (priorLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
  else process.env.RESOURCE_FACTS_LEDGER = priorLedger;
});

function metricBaseline(root: string, count = 100): void {
  const ledger = join(root, 'ledger.jsonl');
  writeFileSync(ledger, '');
  process.env.RESOURCE_FACTS_LEDGER = ledger;
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'scripts/host-name-literal-baseline.json'), JSON.stringify({ metric: 'v9-93298879a441', count, owner: 'GUARDIAN' }));
}

describe('scan', () => {
  test('home-shaped literals on code lines are hits', () => {
    expect(scanHostPathSource(`const repo = '${MAC}/elanous-hq/latest';`).length).toBe(1);
    expect(scanHostPathSource(`  RROOT="${LINUX}/elanous-hq-standby"`).length).toBe(1);
  });
  test('the bare home itself is a literal (terra r1)', () => {
    expect(scanHostPathSource(`const home = '${LINUX}';`).length).toBe(1);
    expect(scanHostPathSource(`HOME=${MAC} run`).length).toBe(1);
  });
  test('two literals on one line count twice (terra r1)', () => {
    expect(scanHostPathSource(`cp '${MAC}/a' '${LINUX}/b'`).length).toBe(2);
  });
  test('comments, tokens, ~ and word lists are not', () => {
    expect(scanHostPathSource(`// was ${MAC}/elanous-hq/latest`)).toEqual([]);
    expect(scanHostPathSource(`# ${LINUX}/x/`)).toEqual([]);
    expect(scanHostPathSource("const repo = '${hq.root}/latest'; const c = '~/.codex/';")).toEqual([]);
    expect(scanHostPathSource("description: 'one of: g/G/home/end/pageup'")).toEqual([]);
  });
});

test('live host and VM names are counted and stale vocabulary is refused', () => {
  const root = mkdtempSync(join(tmpdir(), 'host-live-metric-'));
  try {
    mkdirSync(join(root, 'scripts'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    const ledger = join(root, 'scripts/ledger.jsonl');
    const event = (kind: string, host: string) => JSON.stringify({ event: 'world-actor', at: '2026-12-24T00:00:00Z', by: 'SIM', actor: { id: `${kind}:${host}`, kind, mode: 'owner', registered: true, host } });
    writeFileSync(ledger, `${event('host', 'orchid-node')}\n${event('vm', 'indigo-vm')}\n`);
    writeFileSync(join(root, 'scripts/host-name-literal-baseline.json'), '{"metric":"v10-f37885f57de4","count":2,"owner":"GUARDIAN"}');
    writeFileSync(join(root, 'src/a.ts'), "const a = 'orchid-node'; const b = 'INDIGO-VM'; const c = 'orchid-node-other';\n");
    const output: string[] = [];
    const run = () => runHostLiteralMetricsGate({ cwd: root, ledgerPath: ledger, log: s => output.push(s), error: s => output.push(s) });
    expect(run()).toBe(0);
    expect(output).toContain('registered-host-name-literal-count: 2');
    writeFileSync(join(root, 'src/b.ts'), "const b = 'indigo-vm';\n");
    expect(run()).toBe(1);
    expect(output).toContain('host-name-literal-increase: owner=GUARDIAN baseline=2 current=3 increase=1');
    writeFileSync(ledger, `${event('host', 'orchid-node')}\n${event('vm', 'other-vm')}\n`);
    expect(run()).toBe(1);
    expect(output).toContain('host-name-literal-metric: incompatible or invalid baseline');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('explicit ledger counts registered cloud aliases in policy, code and script', () => {
  const root = mkdtempSync(join(tmpdir(), 'host-alias-metric-'));
  try {
    for (const dir of ['graphs/policies', 'src', 'scripts']) mkdirSync(join(root, dir), { recursive: true });
    const ledger = join(root, 'ledger.jsonl');
    writeFileSync(ledger, JSON.stringify({ event: 'world-actor', at: '2026-12-24T00:00:00Z', by: 'SIM', actor: { id: 'host:orchid-node', kind: 'host', mode: 'owner', registered: true, host: 'orchid-node', meta: { tags: ['cloud-name:indigo-cloud'] } } }) + '\n');
    writeFileSync(join(root, 'graphs/policies/worker.yaml'), 'host: indigo-cloud\n');
    writeFileSync(join(root, 'src/worker.ts'), "const host = 'indigo-cloud';\n");
    writeFileSync(join(root, 'scripts/deploy.sh'), 'ssh indigo-cloud\n');
    writeFileSync(join(root, 'scripts/host-name-literal-baseline.json'), '{"metric":"v10-77d45d3a6e2c","count":2,"owner":"GUARDIAN"}');
    const out: string[] = [];
    expect(runHostLiteralMetricsGate({ cwd: root, ledgerPath: ledger, log: s => out.push(s), error: s => out.push(s) })).toBe(1);
    expect(out).toContain('registered-host-name-literal-count: 3');
    expect(out).toContain('host-name-literal-increase: owner=GUARDIAN baseline=2 current=3 increase=1');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('explicit ledger honors registry owner and retired host lifecycle', () => {
  const root = mkdtempSync(join(tmpdir(), 'host-explicit-lifecycle-'));
  try {
    mkdirSync(join(root, 'scripts'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    const ledger = join(root, 'ledger.jsonl');
    const row = (kind: string, host: string, state: string, alias: string) => JSON.stringify({ event: 'world-actor', at: '2026-12-24T00:00:00Z', by: 'SIM', actor: { id: `${kind}:${host}`, kind, mode: 'owner', registered: true, host, meta: { registryState: state, tags: [`cloud-name:${alias}`] } } });
    writeFileSync(ledger, [row('vm', 'old-node', 'active', 'stale-cloud'), row('host', 'old-node', 'retired', 'old-cloud'), row('vm', 'live-node', 'retired', 'stale-alias'), row('host', 'live-node', 'active', 'current-alias'), row('vm', 'vm-node', 'active', 'vm-cloud')].join('\n') + '\n');
    writeFileSync(join(root, 'src/worker.ts'), "const hosts = 'old-node stale-cloud old-cloud stale-alias live-node current-alias vm-node vm-cloud';\n");
    writeFileSync(join(root, 'scripts/host-name-literal-baseline.json'), '{"metric":"none","count":0,"owner":"GUARDIAN"}');
    const out: string[] = [];
    runHostLiteralMetricsGate({ cwd: root, ledgerPath: ledger, log: s => out.push(s), error: s => out.push(s) });
    expect(out).toContain('registered-host-name-literal-count: 4');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('explicit and environment registry paths count normalized host vocabulary equally', () => {
  const root = mkdtempSync(join(tmpdir(), 'host-vocabulary-parity-'));
  const prior = process.env.RESOURCE_FACTS_LEDGER;
  try {
    mkdirSync(join(root, 'scripts'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    const ledger = join(root, 'ledger.jsonl');
    writeFileSync(ledger, JSON.stringify({ event: 'world-actor', at: '2026-12-24T00:00:00Z', by: 'SIM', actor: { id: 'host:atlas-box', kind: 'host', mode: 'owner', registered: true, host: 'admin@atlas-box:2222', meta: { tags: ['cloud-name:blue-box'] } } }) + '\n');
    writeFileSync(join(root, 'src/worker.ts'), "const hosts = 'atlas-box blue-box';\n");
    writeFileSync(join(root, 'scripts/host-name-literal-baseline.json'), '{"metric":"none","count":0,"owner":"GUARDIAN"}');
    const explicit: string[] = [], environment: string[] = [];
    runHostLiteralMetricsGate({ cwd: root, ledgerPath: ledger, log: s => explicit.push(s), error: s => explicit.push(s) });
    process.env.RESOURCE_FACTS_LEDGER = ledger;
    runHostLiteralMetricsGate({ cwd: root, log: s => environment.push(s), error: s => environment.push(s) });
    expect(explicit).toContain('registered-host-name-literal-count: 2');
    expect(environment).toContain('registered-host-name-literal-count: 2');
  } finally {
    if (prior === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = prior;
    rmSync(root, { recursive: true, force: true });
  }
});

test('registry paths agree on case-insensitive owner precedence', () => {
  const root = mkdtempSync(join(tmpdir(), 'host-owner-case-'));
  const prior = process.env.RESOURCE_FACTS_LEDGER;
  try {
    mkdirSync(join(root, 'scripts'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    const ledger = join(root, 'ledger.jsonl');
    const row = (kind: string, host: string, state: string, alias: string) => JSON.stringify({ event: 'world-actor', at: '2026-12-24T00:00:00Z', by: 'SIM', actor: { id: `${kind}:${host}`, kind, mode: 'owner', registered: true, host, meta: { registryState: state, tags: [`cloud-name:${alias}`] } } });
    writeFileSync(ledger, [row('vm', 'Mixed-node', 'active', 'stale-cloud'), row('host', 'mixed-node', 'retired', 'old-cloud'), row('host', 'fresh-node', 'active', 'fresh-cloud')].join('\n') + '\n');
    writeFileSync(join(root, 'src/worker.ts'), "const hosts = 'stale-cloud old-cloud fresh-node fresh-cloud';\n");
    writeFileSync(join(root, 'scripts/host-name-literal-baseline.json'), '{"metric":"none","count":0,"owner":"GUARDIAN"}');
    const explicit: string[] = [], environment: string[] = [];
    runHostLiteralMetricsGate({ cwd: root, ledgerPath: ledger, log: s => explicit.push(s), error: s => explicit.push(s) });
    process.env.RESOURCE_FACTS_LEDGER = ledger;
    runHostLiteralMetricsGate({ cwd: root, log: s => environment.push(s), error: s => environment.push(s) });
    expect(explicit).toContain('registered-host-name-literal-count: 2');
    expect(environment).toContain('registered-host-name-literal-count: 2');
  } finally {
    if (prior === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = prior;
    rmSync(root, { recursive: true, force: true });
  }
});

test('hostname metric covers hidden policies and non-seed registered machines', () => {
  const root = mkdtempSync(join(tmpdir(), 'host-scope-more-'));
  try {
    for (const dir of ['.rules', '.github/workflows', 'apps/mobile', 'src']) mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, '.rules/fleet.md'), 'route to elanainuc-wsl\n');
    writeFileSync(join(root, '.github/workflows/check.yaml'), 'runs-on: elanainuc-wsl\n');
    writeFileSync(join(root, 'apps/mobile/main.dart'), "const host = 'elanainuc-wsl';\n");
    writeFileSync(join(root, 'src/config.properties'), 'host=elanainuc-wsl\n');
    metricBaseline(root);
    const out: string[] = [];
    expect(runHostLiteralMetricsGate({ cwd: root, log: s => out.push(s), error: s => out.push(s) })).toBe(0);
    expect(out).toContain('registered-host-name-literal-count: 4');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('hostname metric includes application and operational code with a stable seed vocabulary', () => {
  const root = mkdtempSync(join(tmpdir(), 'host-scope-'));
  try {
    for (const dir of ['apps/desktop', 'desktop', 'docker/runner', 'catalog']) mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, 'apps/desktop/main.ts'), "const a = 'gcp921';\n");
    writeFileSync(join(root, 'desktop/worker.py'), "host = 'gcp922' # gcp999\n");
    writeFileSync(join(root, 'docker/runner/start.sh'), 'ssh gcp923\n');
    writeFileSync(join(root, 'docker/runner/Dockerfile'), 'RUN ssh gcp925 # gcp998\n');
    writeFileSync(join(root, 'docker/runner/dispatch'), '#!/bin/sh\nssh gcp926\n');
    writeFileSync(join(root, 'catalog/hosts.yaml'), 'host: gcp924\n');
    metricBaseline(root);
    const out: string[] = [];
    expect(runHostLiteralMetricsGate({ cwd: root, log: s => out.push(s), error: s => out.push(s) })).toBe(0);
    expect(out).toContain('registered-host-name-literal-count: 6');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('hostname metric covers policy markdown and Windows PowerShell without counting comments', () => {
  const root = mkdtempSync(join(tmpdir(), 'host-windows-scope-'));
  try {
    mkdirSync(join(root, 'graphs/policies'), { recursive: true });
    mkdirSync(join(root, 'scripts'), { recursive: true });
    metricBaseline(root);
    writeFileSync(join(root, 'graphs/policies/policy.md'), 'route gcp921\r\n');
    const out: string[] = [];
    const run = () => runHostLiteralMetricsGate({ cwd: root, ledgerPath: join(root, 'absent'), log: s => out.push(s), error: s => out.push(s) });
    expect(run()).toBe(0);
    expect(out).toContain('registered-host-name-literal-count: 1');
    out.length = 0;
    writeFileSync(join(root, 'scripts/start.ps1'), '# gcp922\r\nssh gcp923\r\n');
    expect(run()).toBe(0);
    expect(out).toContain('registered-host-name-literal-count: 2');
    out.length = 0;
    writeFileSync(join(root, 'scripts/start.ps1'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('# gcp922\r\nssh gcp923\r\n', 'utf16le')]));
    expect(run()).toBe(0);
    expect(out).toContain('registered-host-name-literal-count: 2');
    out.length = 0;
    writeFileSync(join(root, 'scripts/start.ps1'), Buffer.from([0xff, 0xfe, 0x61]));
    expect(run()).toBe(1);
    expect(out.some(s => s.includes('invalid UTF-16 PowerShell file'))).toBe(true);
    expect(out.some(s => s.startsWith('registered-host-name-literal-count:'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('hostname metric counts internal symlinked source and excludes registry aliases', () => {
  const root = mkdtempSync(join(tmpdir(), 'host-symlink-'));
  try {
    for (const dir of ['src', 'fixtures', 'graphs/policies']) mkdirSync(join(root, dir), { recursive: true });
    metricBaseline(root);
    writeFileSync(join(root, 'fixtures/target.ts'), "const host = 'gcp921';\n");
    writeFileSync(join(root, 'graphs/policies/host-registry.yaml'), 'host: gcp922\n');
    symlinkSync('../fixtures/target.ts', join(root, 'src/linked.ts'));
    symlinkSync('../graphs/policies/host-registry.yaml', join(root, 'src/registry.yaml'));
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', 'src'], { cwd: root });
    const out: string[] = [];
    const run = () => runHostLiteralMetricsGate({ cwd: root, ledgerPath: join(root, 'absent'), log: s => out.push(s), error: s => out.push(s) });
    expect(run()).toBe(0);
    expect(out).toContain('registered-host-name-literal-count: 1');
    out.length = 0;
    unlinkSync(join(root, 'src/linked.ts'));
    symlinkSync('missing.ts', join(root, 'src/linked.ts'));
    expect(run()).toBe(1);
    expect(out).toContain('host-name-literal-coverage: not-measured — file scan failed');
    expect(out.some(s => s.startsWith('registered-host-name-literal-count:'))).toBe(false);
    out.length = 0;
    unlinkSync(join(root, 'src/linked.ts'));
    symlinkSync('../fixtures', join(root, 'src/linked.ts'));
    expect(run()).toBe(0);
    expect(out).toContain('registered-host-name-literal-count: 1');
    out.length = 0;
    symlinkSync('../fixtures', join(root, 'fixtures/loop'));
    expect(run()).toBe(1);
    expect(out).toContain('host-name-literal-coverage: not-measured — file scan failed');
    unlinkSync(join(root, 'fixtures/loop'));
    out.length = 0;
    unlinkSync(join(root, 'src/linked.ts'));
    symlinkSync(tmpdir(), join(root, 'src/linked.ts'));
    expect(run()).toBe(1);
    expect(out).toContain('host-name-literal-coverage: not-measured — file scan failed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('hostname metric refuses invalid source encodings without emitting a count', () => {
  const root = mkdtempSync(join(tmpdir(), 'host-bad-encoding-'));
  try {
    mkdirSync(join(root, 'src'), { recursive: true });
    metricBaseline(root);
    writeFileSync(join(root, 'src/worker.ts'), Buffer.from([0x67, 0x63, 0x70, 0x00, 0x39]));
    const out: string[] = [];
    expect(runHostLiteralMetricsGate({ cwd: root, ledgerPath: join(root, 'absent'), log: s => out.push(s), error: s => out.push(s) })).toBe(1);
    expect(out).toContain('host-name-literal-coverage: not-measured — file scan failed');
    expect(out.some(s => s.startsWith('registered-host-name-literal-count:'))).toBe(false);
    out.length = 0;
    writeFileSync(join(root, 'src/worker.ts'), Buffer.from([0xc3, 0x28]));
    expect(runHostLiteralMetricsGate({ cwd: root, ledgerPath: join(root, 'absent'), log: s => out.push(s), error: s => out.push(s) })).toBe(1);
    expect(out).toContain('host-name-literal-coverage: not-measured — file scan failed');
    expect(out.some(s => s.startsWith('registered-host-name-literal-count:'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('hostname metric refuses a missing tracked source instead of reporting a smaller count', () => {
  const root = mkdtempSync(join(tmpdir(), 'host-tracked-missing-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: root });
    mkdirSync(join(root, 'src'), { recursive: true });
    metricBaseline(root);
    writeFileSync(join(root, 'src/worker.ts'), "const host = 'gcp921';\n");
    execFileSync('git', ['add', 'src/worker.ts'], { cwd: root });
    unlinkSync(join(root, 'src/worker.ts'));
    const out: string[] = [];
    expect(runHostLiteralMetricsGate({ cwd: root, ledgerPath: join(root, 'absent'), log: s => out.push(s), error: s => out.push(s) })).toBe(1);
    expect(out.some(s => s.startsWith('host-name-literal-metric: scan failed:'))).toBe(true);
    expect(out.some(s => s.startsWith('registered-host-name-literal-count:'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('hostname metric reports an unreadable root as failure without a count', () => {
  const root = mkdtempSync(join(tmpdir(), 'host-missing-'));
  try {
    const out: string[] = [];
    const rc = runHostLiteralMetricsGate({ cwd: join(root, 'missing'), log: s => out.push(s), error: s => out.push(s) });
    expect(rc).toBe(1);
    expect(out.some(s => s.startsWith('host-name-literal-metric: scan failed:'))).toBe(true);
    expect(out.some(s => s.startsWith('registered-host-name-literal-count:'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('hostname growth produces an owner row and invalid baselines fail closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'host-growth-'));
  try {
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src/a.ts'), "const a = 'gcp901';\n");
    metricBaseline(root, 1);
    const out: string[] = [];
    const run = () => runHostLiteralMetricsGate({ cwd: root, log: s => out.push(s), error: s => out.push(s) });
    expect(run()).toBe(0);
    writeFileSync(join(root, 'src/b.ts'), "const b = 'gcp902';\n");
    expect(run()).toBe(1);
    expect(out).toContain('host-name-literal-increase: owner=GUARDIAN baseline=1 current=2 increase=1');
    writeFileSync(join(root, 'scripts/host-name-literal-baseline.json'), '{broken');
    expect(run()).toBe(1);
    expect(out).toContain('host-name-literal-metric: baseline missing or invalid');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the real gate reports hostname occurrences outside the registry', () => {
  const root = mkdtempSync(join(tmpdir(), 'host-count-'));
  try {
    for (const dir of ['graphs/policies', 'src', 'scripts']) mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, 'graphs/policies/host-registry.yaml'), 'hosts: [gcp901]\n');
    writeFileSync(join(root, 'graphs/policies/policy.yaml'), 'host: gcp902\n');
    writeFileSync(join(root, 'src/example.ts'), "const h = 'gcp903'; // gcp904\n");
    writeFileSync(join(root, 'scripts/example.sh'), 'echo gcp905 gcp906\n');
    metricBaseline(root);
    for (let i = 0; i < 2; i++) {
      const out: string[] = [];
      expect(runHostLiteralMetricsGate({ cwd: root, log: s => out.push(s), error: s => out.push(s) })).toBe(0);
      expect(out).toContain('registered-host-name-literal-count: 4');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

describe('scene: lint fails on a new literal', () => {
  const run = (files: Record<string, string>, baseline: Map<string, number>) => {
    const err: string[] = [];
    const scan = () => new Map(Object.entries(files).map(([f, src]) => [f, scanHostPathSource(src)] as const).filter(([, h]) => h.length > 0));
    const rc = runHostPathLiteralGate({ scan, loadBaseline: () => baseline, log: () => {}, error: (m) => err.push(m) });
    return { rc, err };
  };
  test('a new file with a literal fails and names the line', () => {
    const r = run({ 'src/x.ts': `export const R = '${MAC}/elanous-hq/latest';` }, new Map());
    expect(r.rc).toBe(1);
    expect(r.err.join('\n')).toContain('src/x.ts:1');
  });
  test('allowlisted debt passes; one more on the same file fails', () => {
    const one = `a('${LINUX}/a/');`;
    expect(run({ 'scripts/y.sh': one }, new Map([['scripts/y.sh', 1]])).rc).toBe(0);
    expect(run({ 'scripts/y.sh': `${one}\n${one}` }, new Map([['scripts/y.sh', 1]])).rc).toBe(1);
  });
  test('the tree as committed passes (the allowlist only ever shrinks)', () => {
    expect(runHostPathLiteralGate({ log: () => {}, error: () => {} })).toBe(0);
  });
  test('--update refuses growth; --init alone may seed (terra r1)', () => {
    const err: string[] = [];
    let wrote = false;
    const scan = () => new Map([['src/x.ts', scanHostPathSource(`a('${MAC}/a'); b('${MAC}/b');`)]]);
    const base = { scan, loadBaseline: () => new Map([['src/x.ts', 1]]), writeBaseline: () => { wrote = true; }, log: () => {}, error: (m: string) => err.push(m) };
    expect(runHostPathLiteralGate({ ...base, args: ['--update'] })).toBe(1);
    expect(wrote).toBe(false);
    expect(err.join('\n')).toContain('src/x.ts: 2 > allowlist 1');
    expect(runHostPathLiteralGate({ ...base, args: ['--update', '--init'] })).toBe(0);
    expect(wrote).toBe(true);
  });
  test('a changed-files run against the real gate fails on a bare home literal', () => {
    const root = mkdtempSync(join(tmpdir(), 'hp-gate-'));
    try {
      mkdirSync(join(root, 'src'));
      writeFileSync(join(root, 'src/y.ts'), `export const home = '${LINUX}';\n`);
      expect(runHostPathLiteralGate({ cwd: root, args: ['--changed-files', 'src/y.ts'], log: () => {}, error: () => {} })).toBe(1);
      writeFileSync(join(root, 'src/y.ts'), "export const repo = '${hq.root}/latest';\n");
      expect(runHostPathLiteralGate({ cwd: root, args: ['--changed-files', 'src/y.ts'], log: () => {}, error: () => {} })).toBe(0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('simulation fixtures are data; product paths still fail in both scan modes', () => {
    const root = mkdtempSync(join(tmpdir(), 'hp-sim-'));
    try {
      const files = ['src/ux-sim/sim-world/demo/scene.ts', 'src/ux-sim/worlds/packs/demo/scene.yaml', 'src/worker/contract.sim.fixtures.ts'];
      for (const file of files) {
        mkdirSync(join(root, file, '..'), { recursive: true });
        writeFileSync(join(root, file), `value: '${LINUX}/synthetic'\n`);
      }
      const gate = (args: string[]) => runHostPathLiteralGate({ cwd: root, args, log: () => {}, error: () => {} });
      expect(gate([])).toBe(0);
      expect(gate(['--changed-files', ...files])).toBe(0);
      const product = 'src/ux-sim/runtime.ts';
      writeFileSync(join(root, product), `const home = '${LINUX}/actual';\n`);
      expect(gate([])).toBe(1);
      expect(gate(['--changed-files', ...files, product])).toBe(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('relay policy home literals remain visible until moved to configuration', () => {
    const root = mkdtempSync(join(tmpdir(), 'hp-relay-policy-'));
    try {
      const file = 'graphs/policies/spot-pull.yaml';
      mkdirSync(join(root, 'graphs/policies'), { recursive: true });
      writeFileSync(join(root, file), `admin_cli: ${LINUX}/.bun/bin/bun /opt/elanous/bin/elanous.mjs\nread_cli: ${LINUX}/.bun/bin/bun run -\n`);
      for (const args of [[], ['--changed-files', file]]) {
        const errors: string[] = [];
        const rc = runHostPathLiteralGate({ cwd: root, args, log: () => {}, error: s => errors.push(s) });
        expect(rc).toBe(1);
        expect(errors.some(s => s.includes(`${file}: 2 > allowlist 0`))).toBe(true);
        expect(errors.some(s => s.includes(`${file}:1`))).toBe(true);
        expect(errors.some(s => s.includes(`${file}:2`))).toBe(true);
      }
      writeFileSync(join(root, file), 'admin_cli: ~/.bun/bin/bun /opt/elanous/bin/elanous.mjs\nread_cli: ~/.bun/bin/bun run -\n');
      expect(runHostPathLiteralGate({ cwd: root, log: () => {}, error: () => {} })).toBe(0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('baseline round-trips', () => {
    const m = new Map([['src/a.ts', 2], ['scripts/b.sh', 1]]);
    expect(readHostPathBaseline(renderHostPathBaseline(m))).toEqual(m);
  });
});
