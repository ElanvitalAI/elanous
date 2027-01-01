import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { createGridSshBroker } from '../../../grid/ssh-broker.js';
import { createFakeSsh } from '../../fake-ssh.js';
import type { SimWorldScenario } from '../types.js';

// The landed change is a test timeout, not broker logic. Inspect the actual test
// registration structurally so deleting its third argument is a regression.
function integrationTimeout(): number | undefined {
  const file = join(import.meta.dir, '../../../grid/ssh-broker.test.ts');
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  let timeout: number | undefined;
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'sshdTest'
      && ts.isStringLiteral(node.arguments[0]!)
      && node.arguments[0].text === 'default ssh transport runs real OpenSSH against an instrumented sshd for 60 channels') {
      const argument = node.arguments[2];
      if (argument && ts.isNumericLiteral(argument)) timeout = Number(argument.text.replaceAll('_', ''));
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return timeout;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-8284842BC92D9FF2A93E-PROOF',
  title: 'The broker handles 60 synthetic channels and its real SSH test has time to finish',
  async run(ctx) {
    const timeout = integrationTimeout();
    ctx.recorder.event('real-test-timeout', { timeout: timeout ?? null });
    assert.equal(timeout, 30_000, 'The real OpenSSH test must register its 30 second timeout');

    const device = createFakeSsh({ hosts: { gcp1: { activeSessions: 0, maxStartups: 10, maxSessions: 10 } } });
    const controlDir = join(ctx.universeRoot, 'ssh-control');
    const transport = async (host: string, script: string) => {
      const response = await device.openChannel(host, script, 2);
      return { status: response.rc, stdout: response.output, stderr: '' };
    };
    const brokers = Array.from({ length: 3 }, () => createGridSshBroker({
      controlDir, maxSessions: 10, maxRetries: 0, observe: () => undefined, transport,
    }));
    const results = await Promise.all(Array.from({ length: 60 }, (_, i) =>
      brokers[i % 3]!.run('gcp1', `printf request-${i}`, 5_000)));
    const stats = device.channelStats('gcp1');
    const snapshots = brokers.flatMap(broker => broker.snapshot('gcp1'));
    ctx.recorder.event('synthetic-channels', { results: results.length, stats, snapshots, calls: device.calls.length });
    assert.equal(results.length, 60);
    assert.ok(results.every(result => result.status === 0));
    assert.equal(device.calls.length, 60);
    assert.equal(stats.active, 0);
    assert.equal(stats.refused, 0);
    assert.ok(stats.peak > 1 && stats.peak <= 9);
    assert.equal(snapshots.reduce((n, row) => n + row.completed, 0), 60);
    assert.equal(snapshots.reduce((n, row) => n + row.queued + row.active + row.refused, 0), 0);
    return { ok: true };
  },
}];
