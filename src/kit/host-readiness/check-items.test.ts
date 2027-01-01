import { expect, test } from 'bun:test';
import { readFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { judgeReadiness, parseReadinessPolicy, probeScript, parseProbe, readinessPolicyPath } from './index.js';

const policyText = readFileSync(readinessPolicyPath(), 'utf8');

test('real mirror and source checks are measured at every moment', () => {
  const home = mkdtempSync(join(tmpdir(), 'readiness-check-'));
  try {
    const source = join(home, 'source/elanous-agent');
    mkdirSync(source, { recursive: true });
    execFileSync('git', ['init', '-q', source]);
    const mirror = join(home, 'mirror/elanous-agent.git');
    mkdirSync(mirror, { recursive: true });
    const p = parseReadinessPolicy(policyText).policy!;
    const script = probeScript(p).split('\n').filter(line => line.includes('echo "repo=$R"') || line.includes('echo mirror_clean=') || line.includes('echo source_managed=' ) || line.includes('echo "source_whole=')).join('\n');
    const measure = () => parseProbe(execFileSync('sh', ['-c', script], { env: { ...process.env, HOME: home }, encoding: 'utf8' }));
    let readings = measure();
    expect(readings.mirror_clean).toBe('invalid');
    expect(readings.source_managed).toBe('unmanaged-or-worktree');
    for (const moment of ['start', 'bake', 'sweep'] as const) {
      const checks = judgeReadiness(readings, p, null, null, undefined, moment).checks;
      for (const id of ['mirror_clean', 'source_managed']) expect(checks.find(c => c.id === id)).toMatchObject({ ok: false, required: moment !== 'sweep' });
    }
    rmSync(mirror, { recursive: true });
    expect(measure().mirror_clean).toBe('ok');
    execFileSync('git', ['init', '-q', '--bare', mirror]);
    writeFileSync(join(source, '.git/elanous-source-tree-managed'), '');
    readings = measure();
    expect(readings.mirror_clean).toBe('ok');
    expect(readings.source_managed).toBe('ok');
    execFileSync('git', ['-C', source, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture']);
    const commit = execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    execFileSync('git', ['-C', source, 'update-ref', 'refs/remotes/origin/main', commit]);
    rmSync(mirror, { recursive: true });
    expect(measure().source_whole).toBe('ok');
    const pack = join(source, '.git/objects/pack/tmp_pack_cut');
    writeFileSync(pack, '');
    const old = new Date(Date.now() - 11 * 60_000);
    utimesSync(pack, old, old);
    writeFileSync(join(source, '.git/shallow'), '1234567890123456789012345678901234567890\n');
    readings = measure();
    expect(readings.source_whole).toBe('unfinished-pack');
    expect(readings.history_whole).toBe('missing-commit');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('when scopes required checks without hiding their readings', () => {
  const { policy, errors } = parseReadinessPolicy(policyText.replace('bun: { required: true }', 'bun: { required: true, when: [bake, start] }'));
  expect(errors).toEqual([]);
  expect(policy).not.toBeNull();
  for (const moment of ['bake', 'start', 'sweep'] as const) {
    const check = judgeReadiness({}, policy!, null, null, undefined, moment).checks.find(c => c.id === 'bun');
    expect(check).toMatchObject({ ok: false, required: moment !== 'sweep' });
  }
  expect(judgeReadiness({}, policy!, null).checks.find(c => c.id === 'bun')?.required).toBe(false);
});

test('invalid when never silently disables a check', () => {
  const result = parseReadinessPolicy(policyText.replace('bun: { required: true }', 'bun: { required: true, when: [later] }'));
  expect(result.policy).toBeNull();
  expect(result.errors.join(' ')).toContain('checks.bun.when');
});

test('the one readiness policy names preparation checks and main copy', () => {
  const policy = readFileSync(readinessPolicyPath(), 'utf8');
  for (const check of ['mirror_clean', 'source_managed', 'source_whole', 'history_whole']) {
    expect(policy).toContain(`  ${check}:`);
  }
});

test('hq_harvest checks the fleet-repo copy via git-upload-pack and names the path on failure', () => {
  const home = mkdtempSync(join(tmpdir(), 'readiness-harvest-'));
  try {
    const other = join(home, 'source/elanous-agent');
    mkdirSync(other, { recursive: true });
    execFileSync('git', ['init', '-q', other]);
    execFileSync('git', ['-C', other, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture']);
    const p = parseReadinessPolicy(policyText).policy!;
    const script = probeScript(p).split('\n').filter(line => line.includes('hq_harvest=')).join('\n');
    const measure = () => judgeReadiness(parseProbe(execFileSync('sh', ['-c', script], { env: { ...process.env, HOME: home }, encoding: 'utf8' })), p, null).checks.find(c => c.id === 'hq_harvest');

    expect(measure()).toMatchObject({ ok: false, value: 'missing:~/fleet-repo' });

    const fleet = join(home, 'fleet-repo');
    mkdirSync(fleet, { recursive: true });
    execFileSync('git', ['init', '-q', fleet]);
    expect(measure()).toMatchObject({ ok: false, value: 'unreadable:~/fleet-repo' });

    execFileSync('git', ['-C', fleet, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'harvest']);
    expect(measure()).toMatchObject({ ok: true, value: 'ok' });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
