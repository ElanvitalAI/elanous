// A real HQ ledger, launch envelope, empty server body and real hook installer.
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launchEnv } from '../../../agent-mission/launch-env.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { resetOpsValuesMemo } from '../../../kit/ops-values/reader.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-BBCD2460-21791-1-PROOF',
  title: 'A server body installs a hook with the carried push limits',
  async run(ctx) {
    const hq = join(ctx.universeRoot, 'hq'), host = join(ctx.universeRoot, 'host');
    mkdirSync(host, { recursive: true });
    const store = OpsValueStore.open(hq)!;
    try {
      store.set('fleet-conductor.yaml#foreign_pr.file_cap', 73, 'TC', 'scene', null, new Date().toISOString());
      store.set('fleet-conductor.yaml#foreign_pr.extra_files', 7, 'TC', 'scene', null, new Date().toISOString());
    } finally { store.close(); }
    resetOpsValuesMemo();
    const sent = launchEnv(hq);
    execFileSync('git', ['init', '-q', host]);
    const installer = pathToFileURL(resolve('src/worker/capsule-pre-push.ts')).href;
    const reader = pathToFileURL(resolve('src/kit/ops-values/reader.ts')).href;
    const script = `import { installCapsulePush } from ${JSON.stringify(installer)}; import { opsNumber } from ${JSON.stringify(reader)}; import { readFileSync } from 'node:fs'; import { join } from 'node:path'; const dir = installCapsulePush(${JSON.stringify(host)}); let refused = false; try { opsNumber('fleet-conductor.yaml#repair.facts_kept_max'); } catch(e) { refused = String(e).includes('headquarters-only'); } console.log(JSON.stringify({settings: JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')), refused}));`;
    const body = spawnSync(process.execPath, ['-e', script], { cwd: process.cwd(), encoding: 'utf8', env: { NODE_ENV: 'test', PATH: process.env.PATH, HOME: host, ELANOUS_STATE_DIR: host, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness', ...sent } });
    assert.equal(body.status, 0, body.stderr);
    const result = JSON.parse(body.stdout);
    assert.equal(result.settings.fileCap, 73);
    assert.equal(result.settings.extraFiles, 7);
    assert.equal(result.refused, true);

    // Restore the original reach in an isolated policy copy, not in the running checkout.
    const mutantRoot = join(ctx.universeRoot, 'without-repair'), mutantHost = join(ctx.universeRoot, 'mutant-host');
    mkdirSync(join(mutantRoot, 'graphs'), { recursive: true });
    cpSync(resolve('graphs/policies'), join(mutantRoot, 'graphs/policies'), { recursive: true });
    const rules = join(mutantRoot, 'graphs/policies/ops-values/fleet-conductor.yaml');
    let policy = readFileSync(rules, 'utf8');
    for (const key of ['file_cap', 'extra_files']) {
      const line = policy.split('\n').find(row => row.includes(`fleet-conductor.yaml#foreign_pr.${key}:`));
      if (!line || !line.includes('reach: launch')) assert.fail(`missing launch reach for ${key}`);
      policy = policy.replace(line, line.replace('reach: launch', 'reach: headquarters'));
    }
    writeFileSync(rules, policy);
    mkdirSync(mutantHost, { recursive: true });
    execFileSync('git', ['init', '-q', mutantHost]);
    const mutant = spawnSync(process.execPath, ['-e', script.replace(JSON.stringify(host), JSON.stringify(mutantHost))], {
      cwd: process.cwd(), encoding: 'utf8', env: { NODE_ENV: 'test', PATH: process.env.PATH, HOME: mutantHost, ELANOUS_STATE_DIR: mutantHost,
        ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness', ELANOUS_RUNTIME_ROOT: mutantRoot, ...sent },
    });
    assert.notEqual(mutant.status, 0, 'the server body must fail with the original headquarters-only reach');
    assert.match(mutant.stderr, /server body cannot read headquarters-only value: fleet-conductor\.yaml#foreign_pr\.file_cap/);
    assert.equal(existsSync(join(mutantHost, '.git/capsule-hooks/settings.json')), false);
    ctx.recorder.event('carried-push-settings', { fileCap: result.settings.fileCap, extraFiles: result.settings.extraFiles, refused: result.refused, withoutRepair: 'refused-before-install' });
    return { ok: true };
  },
}];
