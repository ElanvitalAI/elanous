import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canaryProbeHeld, holdCanaryProbe } from './canary-probe-hold.js';

test('distinct fully qualified hosts with the same short name do not share a hold', () => {
  const root = mkdtempSync(join(tmpdir(), 'canary-host-domain-'));
  try {
    const release = holdCanaryProbe(root, 'worker.alpha.example', 200);
    try {
      expect(canaryProbeHeld(root, 'worker.alpha.example', 100)).toBe(true);
      expect(canaryProbeHeld(root, 'worker.beta.example', 100)).toBe(false);
    } finally { release(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('independent host leases end on release or exactly at expiry', () => {
  const root = mkdtempSync(join(tmpdir(), 'canary-probe-hold-'));
  try {
    expect(canaryProbeHeld(root, 'server-a', 100)).toBe(false);
    const first = holdCanaryProbe(root, 'Server-A.example', 200);
    const second = holdCanaryProbe(root, 'server-a', 300);
    expect(canaryProbeHeld(root, 'user@SERVER-A', 199)).toBe(true);
    expect(canaryProbeHeld(root, 'server-b', 199)).toBe(false);
    first();
    expect(canaryProbeHeld(root, 'server-a', 200)).toBe(true);
    expect(canaryProbeHeld(root, 'server-a', 299)).toBe(true);
    expect(canaryProbeHeld(root, 'server-a', 300)).toBe(false);
    second();
    second();
    expect(canaryProbeHeld(root, 'server-a', 100)).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
