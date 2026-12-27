import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spotTailscalePinProof } from './spot-tailscale-pin-proof.js';

test('Azure boot installs exactly Tailscale 1.78.3 and refuses wrong or missing downloads', () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-tailscale-test-'));
  try {
    expect(spotTailscalePinProof(root)).toEqual({ first: 0, second: 0, version: '1.78.3', downloadPinned: true, wrong: 1, failed: 1, unsupported: 1, arm: 0 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
