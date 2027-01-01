import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { PlaybookRunner } from '../../../kit/test-playbooks/runner.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLAYBOOK-STARTS-THE-APP-IN-A-CLONE-REST-OPEN',
  title: 'A failed playbook step leaves an honest answer for the remaining steps',
  async run(ctx) {
    const root = ctx.universeRoot;
    const books = join(root, 'graphs/test-playbooks');
    mkdirSync(books, { recursive: true });
    writeFileSync(join(books, 'example.yaml'), 'schema: recipe@1\nkind: test\nid: example\ntitle: { en: Example, ko: Example }\nwhy: Test\narea: chat\nmachines: [mac]\nsteps:\n  - { id: first, do: look, expect: { contains: expected }, within_s: 0 }\n  - { id: second, do: look, expect: { contains: expected }, within_s: 0 }\n  - { id: third, do: look, expect: { contains: expected }, within_s: 0 }\n');
    let calls = 0;
    const runner = new PlaybookRunner({ root, stateRoot: root, commit: 'abcdef1', drivers: { mac: { name: 'fake', actions: ['look'], async look() { calls++; return { text: 'different' }; } } }, acquireMachine: () => ({ row: { id: 'fake', kind: 'mac', processor: 'arm64', entry: { ssh: 'fake' }, purposes: ['chat'], snapshot: 'clean', owner: 'SIM' }, reason: 'fake', lease: {} }), releaseMachine: () => {} });
    const run = await runner.run('example', { kind: 'mac' });
    assert.equal(run.state, 'wrong');
    assert.equal(calls, 1);
    assert.deepEqual(runner.show(run.id).steps.map((s: { step: string; state: string; says?: string }) => [s.step, s.state, s.says]), [
      ['first', 'wrong', 'expectation did not match'],
      ['second', 'not-measured', 'not run after failure at first'],
      ['third', 'not-measured', 'not run after failure at first'],
    ]);
    const source = fileURLToPath(new URL('../../../../graphs/test-playbooks/skydive-permissions-page.yaml', import.meta.url));
    writeFileSync(join(books, 'skydive-permissions-page.yaml'), readFileSync(source));
    const unavailable = new PlaybookRunner({ root, stateRoot: join(root, 'unavailable'), commit: 'abcdef1', drivers: { app: { name: 'unused', actions: ['app.open', 'click'] } }, acquireMachine: () => ({ row: { id: 'clone', kind: 'windows', processor: 'arm64', entry: { prlctl: 'clone' }, purposes: ['chat'], snapshot: '', owner: 'SIM' }, reason: 'fake', lease: {} }), releaseMachine: () => {}, startApp: () => { throw new Error('not-measured: app start unavailable'); } });
    const failed = await unavailable.run('skydive-permissions-page', { kind: 'windows' });
    assert.equal(failed.state, 'not-measured');
    assert.deepEqual(unavailable.show(failed.id).steps.map((s: { step: string; state: string; says: string }) => [s.step, s.state, s.says]), [
      ['open', 'not-measured', 'not run because app start failed'],
      ['more', 'not-measured', 'not run because app start failed'],
      ['page', 'not-measured', 'not run because app start failed'],
    ]);
    ctx.recorder.event('playbook.remaining-steps', { result: run.state, calls });
    return { ok: true };
  },
}];
