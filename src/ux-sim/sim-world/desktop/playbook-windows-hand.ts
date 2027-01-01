import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PlaybookRunner, type PlaybookDriver, type PlaybookRunnerOptions } from '../../../kit/test-playbooks/index.js';
import type { SimWorldScenario } from '../types.js';

const machine = { id: 'clone', kind: 'windows', processor: 'arm64', entry: { prlctl: 'clone' }, carrier: 'sim', purposes: ['desktop'], snapshot: 'clean', owner: 'SIM' };
const recipe = (action: string, shot = false) => `schema: recipe@1\nkind: test\nid: hand-check\ntitle: { en: Hand, ko: 손 }\nwhy: Check the handler\narea: desktop\nmachines: [windows]\nsteps:\n  - { id: step, do: ${action}, target: { name: Editor }, expect: {}${action === 'shot' ? '' : `, shot: ${shot}`} }\n`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLAYBOOK-WINDOWS-HAND', title: 'Missing playbook handlers cannot succeed',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'hand-check');
    const books = join(root, 'graphs/test-playbooks'); mkdirSync(books, { recursive: true });
    const acquire: NonNullable<PlaybookRunnerOptions['acquireMachine']> = () => ({ row: machine, reason: 'sim', lease: {} });
    const release: NonNullable<PlaybookRunnerOptions['releaseMachine']> = () => undefined;
    const driver: PlaybookDriver = { name: 'unwired', actions: ['look', 'click', 'shot'] };
    let vmState = 'stopped';
    const cleanIo: NonNullable<PlaybookRunnerOptions['cleanIo']> = {
      sh: command => ({ status: 0, stdout: command.includes('mkdir') ? 'got' : '' }),
      run(args) {
        switch (args[0]) {
          case 'list': return { status: 0, stdout: 'ID: {12345678-1234-1234-1234-123456789abc}\n' };
          case 'snapshot-list': return { status: 0, stdout: JSON.stringify({ 'abc-def': { name: 'clean' } }) };
          case 'snapshot-switch': vmState = 'stopped'; return { status: 0, stdout: '' };
          case 'status': return { status: 0, stdout: `VM state ${vmState}` };
          case 'start': case 'resume': vmState = 'running'; return { status: 0, stdout: '' };
          case 'suspend': vmState = 'suspended'; return { status: 0, stdout: '' };
          case 'exec': return { status: 0, stdout: (args.at(-1) ?? '').includes('Test-Path') ? 'absent' : '' };
          default: return { status: 1, stdout: '' };
        }
      },
    };
    const runner = new PlaybookRunner({ root, stateRoot: join(root, 'state'), drivers: { windows: driver }, cleanIo, commit: 'abcdef1', acquireMachine: acquire, releaseMachine: release, runLimitMs: 5000 });
    for (const action of ['look', 'click', 'shot']) {
      writeFileSync(join(books, 'hand-check.yaml'), recipe(action));
      const result = await runner.run('hand-check');
      assert.equal(result.state, 'not-measured', `${action}: expected not-measured for missing handler, observed ${result.state}`);
    }
    driver.act = async () => ({ text: 'observed' });
    writeFileSync(join(books, 'hand-check.yaml'), recipe('click', true));
    const missingPicture = await runner.run('hand-check');
    assert.equal(missingPicture.state, 'not-measured', `shot flag: expected not-measured without picture handler, observed ${missingPicture.state}`);
    driver.shot = async () => null;
    const emptyPicture = await runner.run('hand-check');
    assert.equal(emptyPicture.state, 'not-measured', `shot flag: expected not-measured for empty picture, observed ${emptyPicture.state}`);
    let captures = 0;
    driver.shot = async (step, context) => { captures++; writeFileSync(join(context.runDir, 'shots', 'picture.png'), 'simulated guest picture'); return 'picture.png'; };
    const flagResult = await runner.run('hand-check');
    assert.equal(flagResult.state, 'ok', `shot flag: expected ok with retained picture, observed ${flagResult.state}`);
    assert.equal(JSON.parse(readFileSync(join(runner.runsRoot, flagResult.id, 'steps.jsonl'), 'utf8')).picture, 'picture.png');
    writeFileSync(join(books, 'hand-check.yaml'), recipe('shot', true));
    const result = await runner.run('hand-check');
    assert.equal(captures, 2, `expected one capture per successful step, observed ${captures}`);
    assert.equal(result.state, 'ok', `shot: expected ok with retained picture, observed ${result.state}`);
    const events = readFileSync(join(runner.runsRoot, result.id, 'steps.jsonl'), 'utf8');
    assert.equal(JSON.parse(events).picture, 'picture.png', `shot: expected picture.png in step evidence, observed ${events}`);
    ctx.recorder.event('desktop.playbook-handler', { missing: 'not-measured', picture: 'picture.png' });
    return { ok: true };
  },
}];
