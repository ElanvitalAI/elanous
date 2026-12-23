import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parse, stringify } from 'yaml';
import { officePolicy } from '../../../rtcu/office-fanout-job.js';

test('office deadline policy clamps both bounds and rejects unreadable limits', () => {
  const raw = parse(readFileSync(new URL('../../../../graphs/policies/office-fanout.yaml', import.meta.url), 'utf8'));
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'office-deadline-policy-'));
  const previous = process.env.ELANOUS_RUNTIME_ROOT;
  try {
    mkdirSync(join(root, 'graphs/policies'), { recursive: true });
    const path = join(root, 'graphs/policies/office-fanout.yaml');
    process.env.ELANOUS_RUNTIME_ROOT = root;
    for (const key of ['perPcTimeoutMs', 'stopPollMs'] as const) {
      const policy = structuredClone(raw);
      policy[key] = -1;
      writeFileSync(path, stringify(policy));
      expect(officePolicy()[key]).toBe(1);
      policy[key] = Number.MAX_SAFE_INTEGER;
      writeFileSync(path, stringify(policy));
      expect(officePolicy()[key]).toBe(raw.limits[key]);
      delete policy.limits[key];
      writeFileSync(path, stringify(policy));
      expect(() => officePolicy()).toThrow('Invalid office fan-out policy');
    }
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
    else process.env.ELANOUS_RUNTIME_ROOT = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
