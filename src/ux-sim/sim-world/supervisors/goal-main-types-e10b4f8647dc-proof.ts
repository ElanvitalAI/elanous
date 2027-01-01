import { simWorldScenarios as existing } from './goal-land-repair-61446-proof.js';
import { strict as assert } from 'node:assert';
import { join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { MsgStore } from '../../../msg/msg-store.js';
import { liveIncidentIo, postIncidentMail } from '../../../kit/incident/live.js';
import { readIntake } from '../../../kit/cos-capacity/live.js';
import { runCapacitySupervisor } from '../../../kit/cos-capacity/supervisor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-E10B4F8647DC-PROOF',
  title: 'Informational incident mail retains its thread',
  async run(ctx) {
    const previous = await existing[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'main-proof') });
    if (!previous.ok) return previous;
    // Pin the actual test fixture: runtime fallback would otherwise hide a missing required field.
    ctx.readProduct('src/kit/incident/live.ts');
    const source = ts.createSourceFile('live.test.ts', readFileSync(resolve(import.meta.dir, '../../../kit/cos-capacity/live.test.ts'), 'utf8'), ts.ScriptTarget.Latest, true);
    const notices: ts.ObjectLiteralExpression[] = [];
    function visit(node: ts.Node): void {
      if (ts.isObjectLiteralExpression(node) && node.properties.some(p => ts.isPropertyAssignment(p) && p.name.getText(source) === 'dedupeKey' && p.initializer.getText(source) === "'unmapped-info'")) notices.push(node);
      ts.forEachChild(node, visit);
    }
    visit(source);
    assert.equal(notices.length, 1, 'expected exactly one informational test notice');
    const thread = notices[0]!.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText(source) === 'threadRef');
    assert.ok(thread && ts.isPropertyAssignment(thread) && ts.isStringLiteral(thread.initializer), 'notice must supply a literal threadRef');
    assert.equal(thread.initializer.text, 'incident:unmapped-info');

    const now = Date.parse('2026-12-14T00:00:00Z');
    let clock = now;
    const store = new MsgStore(join(ctx.universeRoot, 'msg', 'messages.db'), { now: () => new Date(clock) });
    try {
      const io = liveIncidentIo(ctx.universeRoot, (key, to, body, meta) => postIncidentMail(store, { key, from: 'WATCH', to, body, meta }), { now: () => new Date(now) });
      assert.ok(io?.notify);
      io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: 'unmapped-info', body: 'Information', dedupeKey: 'unmapped-info', mailKind: 'event', actionRequired: false, threadRef: thread.initializer.text });
      const row = readIntake(ctx.universeRoot)[0];
      assert.ok(row && row.due !== undefined);
      const request = store.list('ORG-SENSOR')[0];
      assert.ok(request);
      assert.equal(request.correlationId, 'incident:unmapped-info');
      store.append({ from: 'ORG-SENSOR', to: 'WATCH', body: 'Investigating', replyTo: request.id });
      assert.equal(runCapacitySupervisor(ctx.universeRoot, 'verify', row.due).missing, 0);
      clock = row.due + 1;
      assert.equal(runCapacitySupervisor(ctx.universeRoot, 'verify', clock).missing, 0);
    } finally { store.close(); }
    return { ok: true };
  },
}, {
  id: 'GOAL-LAND-REPAIR-62407-PROOF',
  title: 'Both incident thread and capacity proofs remain runnable',
  async run(ctx) {
    return simWorldScenarios[0]!.run(ctx);
  },
}];
