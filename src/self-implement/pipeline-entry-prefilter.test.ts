import { expect, test } from 'bun:test';
import { directPipelineNodeEntryConstructionViolations } from './graph-templates.js';

test('detects escaped pipeline event literals without parsing unrelated sources', () => {
  expect(directPipelineNodeEntryConstructionViolations({
    'empty.ts': '',
    'unrelated.ts': "log('unrelated');",
    'escaped.ts': [
      "log('\\x70ipeline-node-entry');",
      "log('pipeline-node-entr\\u0079');",
      "log('pipeline-node-en\\\ntry');",
      "log(`pipeline-node-entry`);",
    ].join('\n'),
  })).toEqual(['escaped.ts:1', 'escaped.ts:2', 'escaped.ts:3', 'escaped.ts:5']);
});
