import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runLadderBatch } from '../fleet/capsule-isolation-ladder.js';
import { capsuleScene } from '../fleet/subagent-capsule-path.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIGHT-WORK-STAYS-LIGHT',
  title: 'Light work records its outcome without a checkout',
  async run(ctx) {
    const errors: string[] = [];
    const cases = [
      { id: 'watch', verb: 'watch', level: 'L0' },
      { id: 'decide', verb: 'decide', level: 'L0' },
      { id: 'remember', verb: 'remember', level: 'L0' },
      { id: 'research', verb: 'research', level: 'L0' },
      { id: 'read', verb: 'research', isolationTags: ['verb:research', 'repo:read'], level: 'L1' },
      { id: 'verify', verb: 'verify', level: 'L1' },
      { id: 'document', verb: 'make', files: ['docs/report.md'], level: 'L2a' },
    ];
    const goals = cases.map(({ level: _level, ...c }) => ({ ...c, goal: `Analyze ${c.id}.` }));
    const root = join(ctx.universeRoot, 'light');
    // Verify now requires an actual pinned-snapshot read and a completed review.
    // Keep the generic light-work responses for the other verbs.
    const toolCall = process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL;
    const responseRules = process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES;
    let got: Awaited<ReturnType<typeof runLadderBatch>>;
    try {
      process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL = JSON.stringify({
        when: 'Review the pinned snapshot using SnapshotRead', name: 'SnapshotRead', args: { operation: 'show', path: 'note' },
      });
      process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES = JSON.stringify([
        { when: 'Review the pinned snapshot using SnapshotRead', text: '{"verdict":"pass","findings":[]}' },
      ]);
      got = await runLadderBatch(root, goals, () => undefined);
    } finally {
      if (toolCall === undefined) delete process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL;
      else process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL = toolCall;
      if (responseRules === undefined) delete process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES;
      else process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES = responseRules;
    }
    for (const c of cases) {
      const rows = got.rows.filter(r => r.goal === `Analyze ${c.id}.` && !('kind' in r));
      const artifacts = got.artifacts.filter(a => a.goal === `Analyze ${c.id}.`);
      const envelope = got.result.envelopes.find(e => e.id === c.id);
      if (!rows.length || rows.some(r => r.level !== c.level) || envelope?.state !== 'done' || !artifacts.length)
        errors.push(`${c.id}: ${JSON.stringify({ rows, envelope, artifacts })}`);
      if (c.level !== 'L2a' && artifacts.some(a => {
        const path = join(a.dir, 'subagent-outcome.json');
        if (!existsSync(path)) return true;
        const out = JSON.parse(readFileSync(path, 'utf8'));
        return out.level !== c.level || out.ok !== true || !out.text;
      })) errors.push(`${c.id}: missing outcome`);
    }
    const verifyArtifact = got.artifacts.find(a => a.goal === 'Analyze verify.');
    const receiptPath = verifyArtifact && join(verifyArtifact.dir, 'review.receipt.json');
    if (!receiptPath || !existsSync(receiptPath)) errors.push('verify review receipt missing');
    else {
      const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
      if (receipt.event !== 'review.receipt' || receipt.verb !== 'verify' || receipt.isolation !== 'L1'
        || receipt.reviewed !== true || receipt.verdict !== 'pass' || !Array.isArray(receipt.findings) || receipt.findings.length !== 0)
        errors.push(`verify review incomplete: ${JSON.stringify(receipt)}`);
    }
    const outcomes = join(root, 'state', 'capsule-workspace-outcomes.jsonl');
    if (!existsSync(outcomes) || !readFileSync(outcomes, 'utf8').includes('"level":"L2a"')) errors.push('document outcome missing');
    if (got.folders.length !== 0) errors.push(`unexpected checkouts: ${got.folders.length}`);

    const unknown = await runLadderBatch(join(ctx.universeRoot, 'unknown'),
      [{ id: 'unknown', goal: 'Unknown work', isolationTags: ['unrecognized:x'] }], () => undefined);
    if (unknown.rows[0]?.level !== 'L3' || unknown.rows[0]?.tag !== 'unknown:unrecognized:x' || unknown.result.envelopes[0]?.state !== 'refused')
      errors.push(`unknown kind changed: ${JSON.stringify(unknown.rows)}`);

    // The #57846 regression: an explicitly requested standalone document must not
    // report success without a valid handoff envelope, even at a light floor.
    for (const artifact of ['empty', 'valid'] as const) {
      const doc = await capsuleScene(join(ctx.universeRoot, `standalone-${artifact}`), false, undefined, false,
        undefined, undefined, undefined, false, { level: 'L1', artifact });
      const result = doc.result.envelopes[0];
      if (artifact === 'empty' ? result?.state === 'done' || !result?.summary.includes('done without artifact')
        : result?.state !== 'done' || !result.summary.includes('test.report') || !existsSync(join(doc.artifacts[0]!, 'result.artifact.json')))
        errors.push(`standalone ${artifact}: ${JSON.stringify(result)}`);
    }

    const twenty = await runLadderBatch(join(ctx.universeRoot, 'twenty'),
      Array.from({ length: 20 }, (_, i) => ({ id: `light-${i}`, goal: `Analyze light ${i}.`, verb: 'research' })), () => undefined);
    if (twenty.folders.length !== 0 || twenty.result.envelopes.length !== 20 || twenty.result.envelopes.some(e => e.state !== 'done')
      || twenty.artifacts.length !== 20 || twenty.artifacts.some(a => !existsSync(join(a.dir, 'subagent-outcome.json'))))
      errors.push(`twenty: ${JSON.stringify({ folders: twenty.folders.length, envelopes: twenty.result.envelopes, artifacts: twenty.artifacts.length })}`);
    ctx.recorder.event('light-work', { levels: got.rows.map(r => r.level), checkoutsAfter: twenty.folders.length, works: 20 });
    return errors.length ? simWorldFailure(errors.join('\n'), 'Light work placement or outcome mismatch') : { ok: true };
  },
}];
