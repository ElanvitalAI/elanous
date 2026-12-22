import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const id = 'GOAL-HEAL-LOOP-POLICY-PATH-INSTALLED-PROOF';
// Process lifecycle edges are n/a: this change resolves data files, not process ownership.
// Relocate the actual tick module; dependencies stay at their source addresses, without mocking the policy reader.
export async function installedTick(mode: 'present' | 'missing' | 'invalid', legacy = false) {
  const root = mkdtempSync(join(tmpdir(), 'heal-installed-'));
  try {
    const installed = join(root, 'installed'), cwd = join(root, 'unrelated'), state = join(root, 'state');
    cpSync(join(repo, 'graphs/policies'), join(installed, 'graphs/policies'), { recursive: true, dereference: true });
    mkdirSync(cwd);
    const file = join(installed, 'graphs/policies/heal-loop.yaml');
    if (mode === 'missing') rmSync(file);
    if (mode !== 'missing') writeFileSync(file, mode === 'invalid' ? 'intake_max: nope\nkpi_window_min: 1\n'
      : readFileSync(join(repo, 'graphs/policies/heal-loop.yaml'), 'utf8'));
    const original = join(repo, 'src/guardian/heal-loop.ts');
    let source = readFileSync(original, 'utf8').replace(/from '(\.[^']+)'/g,
      (_, rel: string) => `from '${resolve(dirname(original), rel).replace(/\.js$/, '.ts')}'`);
    if (legacy) source = source.replace("join(policiesDir(), 'heal-loop.yaml')", "join(import.meta.dir, '../../graphs/policies/heal-loop.yaml')").replace('} catch (e) {', '} catch (e) { throw e;');
    const module = join(root, 'bundle/heal-loop.mjs');
    mkdirSync(dirname(module));
    writeFileSync(module, new Bun.Transpiler({ loader: 'ts', target: 'bun' }).transformSync(source));
    const entry = join(root, 'entry.ts');
    writeFileSync(entry, `import { healTick } from ${JSON.stringify(module)};
import { loadReadinessPolicy } from ${JSON.stringify(join(repo, 'src/kit/host-readiness/index.ts'))};
const row = await healTick(${JSON.stringify(state)}, { policy: loadReadinessPolicy(), done: null,
  hosts: [], now: () => new Date('2026-12-21T00:00:00Z'),
  ssh: async () => { throw Error('empty intake must not use SSH'); }, writeRows: () => 0 });
console.log('HEAL_RESULT=' + JSON.stringify(row));`);
    const child = spawnSync(process.execPath, [entry], { cwd, encoding: 'utf8', timeout: 30_000,
      env: { ...process.env, HOME: root, ELANOUS_RUNTIME_ROOT: installed,
        ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: state, ELANOUS_TEST: '1' } });
    assert.equal(child.status, 0, child.stderr);
    const line = child.stdout.split('\n').find(s => s.startsWith('HEAL_RESULT='));
    assert(line, child.stdout);
    const row = JSON.parse(line.slice('HEAL_RESULT='.length));
    assert.deepEqual(JSON.parse(readFileSync(join(state, 'loop-agents/heal/last-tick.json'), 'utf8')), row);
    if (row.outcome === 'error') assert(readFileSync(join(state, 'loop-agents/heal/heal-actions.jsonl'), 'utf8').includes(row.error));
    return row;
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = (['present', 'missing', 'invalid'] as const).map(mode => ({
  id: mode === 'present' ? id : `${id}-EDGE-${mode.toUpperCase()}`,
  title: `Installed heal tick: ${mode} policy with unrelated cwd and relocated module`,
  async run(ctx) {
    const row = await installedTick(mode);
    assert.equal(row.outcome, mode === 'present' ? 'ok' : 'error');
    assert.equal(row.processed, 0);
    if (mode !== 'present') assert.match(row.error, /HEAL policy heal-loop.yaml unavailable or invalid:/);
    if (mode === 'invalid') assert.match(row.error, /finite numbers/);
    if (mode === 'missing') assert.match(row.error, /ENOENT/);
    ctx.recorder.event('heal.policy.tick', row);
    return { ok: true };
  },
}));
