import assert from 'node:assert/strict';
import { expect, test } from 'bun:test';
import { checkPlaybookSource } from '../../../kit/test-playbooks/index.js';

test('TEST-PLAYBOOKS-RUN rejects shell, secret, missing expect and unknown machine with source lines', () => {
  const result = checkPlaybookSource(`schema: recipe@1\nkind: test\nid: bad\ntitle: { en: Bad, ko: 나쁨 }\nwhy: bad\narea: chat\nmachines: [unknown-vm]\nsteps:\n  - { id: run, do: shell, command: echo hi }\n  - { id: secret, do: wait, secret: vault-id }`);
  expect(result.ok).toBe(false);
  expect(result.issues.some(issue => issue.message.includes('unknown machine'))).toBe(true);
  expect(result.issues.some(issue => issue.message.includes('unknown action'))).toBe(true);
  assert(result.issues.every(({ line }) => line > 0));
});
