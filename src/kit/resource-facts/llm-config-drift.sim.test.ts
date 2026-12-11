// LLM-CONFIG-DRIFT scene (12-10 msb1 · minih · aws2): a hand patch left in the host config after a codex exhaustion is drift
// while the llm-accounts pack is usable · the guardian baseline item senses it (drift= lines) and converges it · a
// `config set` on such a key is a legacy write · no pack = the config keys ARE the policy (no drift). Literals (rule 11).
import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { lintAgentDir } from '../../loop-agent/v3/agent-yaml.js';
import { runStateConverge, type ConvergeTarget } from '../../loop-agent/v3/state-converge.js';
import { llmAccountsViewYaml } from './llm-pack.js';
import { simCli } from '../../ux-sim/in-process-cli.js';
import { parse } from 'yaml';
import { configDrift, isLegacyKey, loadDriftPolicy } from './llm-config-drift.js';

const pol = loadDriftPolicy();
// msb1 12-10 before the fix (values as seen · no secret in these keys)
const msb1 = { llm: { provider: 'openai-codex', codexAccountRotation: true, codexAccountRotationThresholdPercentByAccount: { default: 1, team: 100, third: 100 }, codexAccountOrder: ['team', 'third'] } };
const aws2 = { llm: { codexAccountRotation: false } };
const clean = { llm: { provider: 'openai-codex', model: 'gpt' } };

test('the hand patch from an exhaustion is drift while the pack is usable — every legacy key, its value shown', () => {
  expect(configDrift(msb1, true, pol).map(r => r.key)).toEqual(['llm.codexAccountRotation', 'llm.codexAccountRotationThresholdPercentByAccount', 'llm.codexAccountOrder']);
  expect(configDrift(aws2, true, pol)).toEqual([{ key: 'llm.codexAccountRotation', value: false }]);
  expect(configDrift(clean, true, pol)).toEqual([]);
});
test('no usable pack → the config keys are the policy, never drift', () => {
  expect(configDrift(msb1, false, pol)).toEqual([]);
});
test('a config set on a legacy key (or inside it, or a parent object carrying one) is flagged; other llm keys are not', () => {
  expect(isLegacyKey('llm', pol, { codexAccountRotation: false })).toBe(true);
  expect(isLegacyKey('llm', pol, { provider: 'x' })).toBe(false);
  expect(isLegacyKey('llm.codexAccountRotationThresholdPercentByAccount.default', pol)).toBe(true);
  expect(isLegacyKey('llm.codexAccountOrder', pol)).toBe(true);
  expect(isLegacyKey('llm.provider', pol)).toBe(false);
  expect(isLegacyKey('llm.codexAccountRotationX', pol)).toBe(false);
  expect(pol.emergencyDoor).toContain('--until-event reset:');
});
test('the guardian baseline senses drift= on every host and converges through eln policy drift --converge', () => {
  const spec = parse(readFileSync(join(resolve(import.meta.dir, '../../..'), 'graphs/loop-agents/guardian/host-baseline.yaml'), 'utf8')) as { items: Array<{ id: string; on?: unknown; sense: { run?: { argv: string[]; count?: string } }; expect: { equals?: number }; fix: { run?: { argv: string[] } } }> };
  const it = spec.items.find(i => i.id === 'llm-config-drift')!;
  expect(it.on).toBeUndefined();   // every host, the HQ included
  expect(it.sense.run?.argv.slice(1)).toEqual(['policy', 'drift']);
  expect(it.sense.run?.count).toBe('drift=');
  expect(it.expect.equals).toBe(0);
  expect(it.fix.run?.argv.slice(1)).toEqual(['policy', 'drift', '--converge']);
});

// The real baseline engine (shipped guardian plugin YAML) ⊕ the real CLI in an isolated config dir per host: sense (drift=
// count) → fix (policy drift --converge) → re-sense 0 · the config backup and the drift ledger line are on the host.
const REPO = resolve(import.meta.dir, '../../..');
const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
test('engine: msb1-like host drift → baseline item senses 2 → converges through the real CLI → re-sense 0 · backup ⊕ ledger · clean HQ untouched', () => {
  const lint = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'guardian'));
  const full = lint.compiled!.subs.find(s => s.id === 'host-baseline')!.stateConverge!;
  const spec = { ...full, items: full.items.filter(i => i.id === 'llm-config-drift') };
  expect(spec.items).toHaveLength(1);
  const root = mkdtempSync(join(tmpdir(), 'llm-drift-engine-')); roots.push(root);
  for (const h of ['hq', 'h1']) {
    const inst = join(root, h, '.local', 'share', 'elanous', 'bin'); mkdirSync(inst, { recursive: true });
    // the «installed» elanous of this host = the real CLI tree through the one test CLI door (simCli · R-LIVE10)
    writeFileSync(join(inst, 'elanous'), `#!/bin/sh\nexec ${process.execPath} ${join(root, 'boot.ts')} "$@"\n`);
    chmodSync(join(inst, 'elanous'), 0o755);
    mkdirSync(join(root, h, '.elanous'), { recursive: true });
  }
  writeFileSync(join(root, 'h1', '.elanous', 'config.json'), JSON.stringify({ llm: { provider: 'openai-codex', codexAccountRotationThresholdPercentByAccount: { default: 1 }, codexAccountOrder: ['team', 'third'] } }));
  writeFileSync(join(root, 'hq', '.elanous', 'config.json'), JSON.stringify({ llm: { provider: 'openai-codex' } }));
  // the test universe points the pack at an absent file — each host gets the repo pack and its own state dir
  writeFileSync(join(root, 'pack.yaml'), llmAccountsViewYaml());
  writeFileSync(join(root, 'boot.ts'), `import { simCli } from ${JSON.stringify(join(REPO, 'src', 'ux-sim', 'in-process-cli.ts'))};
const home = process.env.HOME!; const cfg = home + '/.elanous';
const r = await simCli(['--config-dir', cfg, ...process.argv.slice(2)], { allowPaths: [['policy', 'drift']], stateRoot: cfg + '/state', configRoot: cfg,
  env: { LLM_ACCOUNT_POLICY_PACK: process.env.LLM_ACCOUNT_POLICY_PACK, LLM_ACCOUNT_POLICY_OVERLAY: process.env.LLM_ACCOUNT_POLICY_OVERLAY } });
process.stdout.write(r.stdout); process.stderr.write(r.stderr); process.exit(r.exitCode);
`);
  const exec = (t: ConvergeTarget, program: string): string | null => {
    const r = spawnSync('python3', ['-'], { input: program, encoding: 'utf8', timeout: 90_000, env: { ...process.env, HOME: join(root, t.id), LLM_ACCOUNT_POLICY_PACK: join(root, 'pack.yaml'), LLM_ACCOUNT_POLICY_OVERLAY: join(root, t.id, 'overlay.yaml'), ELANOUS_STATE_DIR: join(root, t.id, '.elanous', 'state') } });
    return r.status === 0 ? r.stdout : null;
  };
  const posts: string[] = []; const sent: Record<string, string> = {};
  const at = '2026-12-10T12:00:00.000Z';
  const r = runStateConverge(spec, { at, nowMs: Date.parse(at), stateRoot: root, ledgerHosts: () => ['h1'], selfHost: () => 'hq', exec, sent, mark: (k, v) => { sent[k] = v; }, post: (k) => { posts.push(k); return posts.length; } });
  const st = Object.fromEntries(r.results.map(x => [`${x.target}:${x.item}`, x.status]));
  expect(st['h1:llm-config-drift']).toBe('converged');
  expect(st['hq:llm-config-drift']).toBe('ok');
  const after = JSON.parse(readFileSync(join(root, 'h1', '.elanous', 'config.json'), 'utf8')) as { llm: Record<string, unknown> };
  expect(after.llm.codexAccountOrder).toBeUndefined();
  expect(after.llm.codexAccountRotationThresholdPercentByAccount).toBeUndefined();
  expect(after.llm.provider).toBe('openai-codex');   // only the drift keys go
  expect(readdirSync(join(root, 'h1', '.elanous')).some(f => f.includes('.bak'))).toBe(true);
  const ledger = join(root, 'h1', '.elanous', 'state', 'resource-facts', 'llm-config-drift.jsonl');
  expect(ledger).not.toBe('');
  const rows = readFileSync(ledger, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { action: string; key?: string; ok?: boolean });
  expect(rows[0]!.action).toBe('converge-begin');
  expect(rows.slice(1).map(r => `${r.key}:${r.ok}`).sort()).toEqual(['llm.codexAccountOrder:true', 'llm.codexAccountRotationThresholdPercentByAccount:true']);
  expect(existsSync(join(root, 'loop-agents', 'guardian', 'host-baseline', 'LEDGER.jsonl'))).toBe(true);
  expect(posts).toEqual([]);
}, 240_000);

// the real CLI tree through the one test CLI door (simCli · in-process · isolated config ⊕ state roots under the test root)
function seamWorld(tag: string) {
  const root = mkdtempSync(join(tmpdir(), `llm-drift-${tag}-`)); roots.push(root);
  const cfgDir = join(root, '.elanous'); mkdirSync(cfgDir, { recursive: true });
  const before = JSON.stringify({ llm: { provider: 'openai-codex', codexAccountOrder: ['team'], codexAccountRotation: false } });
  writeFileSync(join(cfgDir, 'config.json'), before);
  writeFileSync(join(root, 'pack.yaml'), llmAccountsViewYaml());
  const state = join(root, 'state');
  const cli = (extra: Record<string, string>, ...a: string[]) => simCli(['--config-dir', cfgDir, 'policy', 'drift', ...a], { allowPaths: [['policy', 'drift']], stateRoot: state, configRoot: cfgDir,
    env: { LLM_ACCOUNT_POLICY_PACK: join(root, 'pack.yaml'), LLM_ACCOUNT_POLICY_OVERLAY: join(root, 'overlay.yaml'), ...extra } });
  const ledgerOf = async () => {
    const ledger = (JSON.parse((await cli({}, '--json')).stdout.trim().split('\n').pop()!) as { ledger: string }).ledger;
    if (!ledger.startsWith(root)) throw new Error(`ledger ${ledger} is outside the test root — refusing to touch it`);   // never a real state dir
    return ledger;
  };
  const rows = (ledger: string) => (existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { action: string; key?: string; ok?: boolean }) : []);
  const config = () => JSON.parse(readFileSync(join(cfgDir, 'config.json'), 'utf8')) as { llm: Record<string, unknown> };
  return { cfgDir, cli, ledgerOf, rows, config, before };
}
const line = (x: { action: string; key?: string; ok?: boolean }) => `${x.action}:${x.key ?? '-'}:${x.ok ?? '-'}`;

test('converge with an unwritable ledger changes nothing and exits 1', async () => {
  const w = seamWorld('ledger');
  const ledger = await w.ledgerOf();
  const dir = join(ledger, '..'); rmSync(dir, { recursive: true, force: true }); mkdirSync(join(dir, '..'), { recursive: true });
  writeFileSync(dir, 'a file where the ledger dir should be');   // the ledger cannot be written
  const r = await w.cli({}, '--converge');
  expect(r.exitCode).toBe(1);
  expect(r.stderr).toContain('nothing changed');
  expect(w.config().llm.codexAccountOrder).toEqual(['team']);
}, 120_000);
test('saveUserConfig itself fails (backup written) → every key ok:false · rc 1 · config untouched', async () => {
  const w = seamWorld('savefail');
  const ledger = await w.ledgerOf();
  const r = await w.cli({ ELANOUS_TEST_DRIFT_SAVE_FAIL: '1' }, '--converge');
  expect(r.exitCode).toBe(1);
  expect(w.config().llm.codexAccountOrder).toEqual(['team']);
  expect(w.rows(ledger).map(line)).toEqual(['converge-begin:-:-', 'unset:llm.codexAccountRotation:false', 'unset:llm.codexAccountOrder:false']);
}, 120_000);
test('a result-row write fails mid-way (2 keys · fails after begin ⊕ 1 row) → the change stands, the failure is reported · rc 1', async () => {
  const w = seamWorld('midledger');
  const ledger = await w.ledgerOf();
  const r = await w.cli({ ELANOUS_TEST_DRIFT_LEDGER_FAIL_AFTER: '2' }, '--converge');
  expect(r.exitCode).toBe(1);
  expect(r.stderr).toContain('could not be written');
  expect(w.config().llm.codexAccountOrder).toBeUndefined();
  expect(w.rows(ledger).map(line)).toEqual(['converge-begin:-:-', 'unset:llm.codexAccountRotation:true']);
}, 120_000);
