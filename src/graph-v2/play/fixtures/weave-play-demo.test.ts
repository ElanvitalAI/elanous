import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { lowerGraphV2 } from '../../lower.js';

test('the Play demo lowers with its complete purpose and approval path', () => {
  const yaml = readFileSync(join(import.meta.dir, 'weave-play-demo.yaml'), 'utf8');
  const result = lowerGraphV2(yaml);
  expect(result.errors).toEqual([]);
  expect(result.template?.nodes.some(node => node.nodeId === 'approve-post')).toBe(true);
  expect(yaml).toContain('Read a shared link, decide whether it is worth posting, post a short note to the team channel');
});
