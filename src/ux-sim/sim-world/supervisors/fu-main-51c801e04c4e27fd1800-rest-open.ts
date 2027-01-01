import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runCompactPipeline } from '../../../compact/pipeline.js';
import { archiveReferencePath, recoverToolOutputChunk } from '../../../compact/archive.js';
import type { LLMMessage } from '../../../llm/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-51C801E04C4E27FD1800-REST-OPEN',
  title: 'Budget trim and microcompact keep recoverable results',
  async run(ctx) {
    try {
      const dir = join(ctx.universeRoot, 'long-archive-directory-'.repeat(6));
      mkdirSync(dir, { recursive: true });
      const huge = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n');
      const messages: LLMMessage[] = [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'old-short', content: 'small' }] }];
      for (let i = 1; i <= 6; i++) messages.push({ role: i % 2 ? 'user' : 'assistant', content: [{ type: 'tool_result', tool_use_id: `old-${i}`, content: huge }] });
      for (let i = 1; i <= 4; i++) messages.push({ role: i % 2 ? 'user' : 'assistant', content: [{ type: 'tool_result', tool_use_id: `new-${i}`, content: 'small' }] });
      const original = JSON.stringify(messages);
      const result = await runCompactPipeline(messages, { policy: { toolOutputCharBudget: archiveReferencePath('default', dir).length + 512, toolOutputTailLines: 5, microcompactAgeThreshold: 2, preserveLastN: 4, archiveDir: dir } });
      assert.equal(result.diagnostics.layer1ResponsesTrimmed, 6);
      assert.ok(result.diagnostics.layer1ToolOutputBudgetSavedChars > 0);
      assert.equal(result.diagnostics.layer2MicrocompactCleared, 1);
      assert.equal(result.diagnostics.archived, 7);
      assert.match(JSON.stringify(result.messages[0]), /\[Old tool result content cleared\]/);
      for (let i = 1; i <= 6; i++) {
        const content = result.messages[i]!.content;
        assert.ok(Array.isArray(content));
        const block = content[0];
        assert.ok(block && block.type === 'tool_result' && typeof block.content === 'string');
        assert.match(block.content, /\[Full output saved to:/);
        assert.ok(block.content.includes(`[tool_use_id: "old-${i}"]`));
        const recovered = recoverToolOutputChunk('default', `old-${i}`, 0, 20, dir);
        assert.equal(recovered.ok, true);
        if (recovered.ok) assert.equal(recovered.content, 'line 0\nline 1\nline 2');
      }
      assert.deepEqual(result.messages.slice(7), messages.slice(7));
      assert.equal(JSON.stringify(messages), original);
      ctx.recorder.event('compact.layers-preserve-recovery', { trimmed: 6, cleared: 1, archived: 7 });
      return { ok: true };
    } catch (error) { return simWorldFailure(`compact pipeline: ${String(error)}`); }
  },
}];
