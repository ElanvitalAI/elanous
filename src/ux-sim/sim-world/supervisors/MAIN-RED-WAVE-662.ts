import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spotCatchupFixture } from '../../../res-graphs/spot-catchup.fixture.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-RED-WAVE-662',
  title: 'A fresh actuator resumes native installation in the same worker checkout',
  async run({ universeRoot, recorder }) {
    const home = mkdtempSync(join(universeRoot, 'worker-'));
    const { run, repo, git, origin, addons } = spotCatchupFixture(home);
    const interrupt = join(home, 'interrupt');
    const adds = join(home, 'fleet-adds');
    writeFileSync(interrupt, '');
    const first = await run();
    recorder.event('interrupted', { status: first.status });
    assert.equal(first.status, 1);
    assert.match(first.stderr, /native install failed on spot-sim/);
    assert.equal(existsSync(adds), false);
    const head = git('-C', repo, 'rev-parse', 'HEAD');
    assert.equal(head, git('-C', origin, 'rev-parse', 'main'));
    const marker = join(git('-C', repo, 'rev-parse', '--absolute-git-dir'), 'before-restart');
    writeFileSync(marker, head);
    unlinkSync(interrupt);

    // Each run starts a new actuator process. Only the worker filesystem survives.
    const resumed = await run();
    assert.equal(resumed.status, 0, resumed.stderr);
    assert.equal(readFileSync(marker, 'utf8'), head);
    assert.equal(git('-C', repo, 'rev-parse', 'HEAD'), head);
    assert.equal(readFileSync(adds, 'utf8'), 'add\n');
    for (const name of addons) assert.ok(existsSync(join(repo, 'node_modules', name, 'index.js')));
    recorder.event('resumed', { status: resumed.status, head });
    return { ok: true };
  },
}];
