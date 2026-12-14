// ACP-BIN-OWN-PACKAGE-FIRST — an installed eln started inside a git checkout spawns the ACP adapter it shipped
// with, not the checkout's copy (12-05 gcp1: eln OP spawned seats/OP/node_modules/.bin/claude-agent-acp).
import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveAcpBinPath, resolveReviewAcpBinPath } from './client.js';

const spec = { id: 'claude', command: 'claude-agent-acp' } as const;

function fakeBin(root: string): string {
  const dir = join(root, 'node_modules', '.bin');
  mkdirSync(dir, { recursive: true });
  const bin = join(dir, spec.command);
  writeFileSync(bin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  return bin;
}

describe('resolveAcpBinPath — own package root before cwd', () => {
  it('an installed package and a checkout cwd both hold the adapter → the package one is spawned', () => {
    const base = mkdtempSync(join(tmpdir(), 'acp-bin-order-'));
    try {
      const pkgBin = fakeBin(join(base, 'install'));
      fakeBin(join(base, 'checkout'));
      const empty = join(base, 'empty');
      mkdirSync(empty);
      const r = resolveAcpBinPath(spec, { configuredPath: null, packageRoot: join(base, 'install'), cwd: join(base, 'checkout'), env: { PATH: empty }, homedir: empty });
      expect(r).toMatchObject({ ok: true, path: pkgBin, status: 'installed-node-modules' });
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('an explicit extra candidate beats an unrelated checkout copy but not the package copy', () => {
    const base = mkdtempSync(join(tmpdir(), 'acp-bin-order-'));
    try {
      mkdirSync(join(base, 'install'));
      fakeBin(join(base, 'checkout'));
      const extraBin = join(base, 'approved', spec.command);
      mkdirSync(join(base, 'approved'), { recursive: true });
      writeFileSync(extraBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const empty = join(base, 'empty');
      mkdirSync(empty);
      const resolveAdapter = () => resolveAcpBinPath({ ...spec, extraBinCandidates: [extraBin] }, {
        configuredPath: null, packageRoot: join(base, 'install'), cwd: join(base, 'checkout'),
        env: { PATH: empty }, homedir: empty,
      });
      expect(resolveAdapter()).toMatchObject({ ok: true, path: extraBin, status: 'extra-candidate' });

      const pkgBin = fakeBin(join(base, 'install'));
      expect(resolveAdapter()).toMatchObject({ ok: true, path: pkgBin, status: 'installed-node-modules' });
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('review does not mistake a checkout adapter for the installed adapter', () => {
    const base = mkdtempSync(join(tmpdir(), 'acp-review-bin-'));
    try {
      const install = join(base, 'install');
      const checkout = join(base, 'checkout');
      const empty = join(base, 'empty');
      mkdirSync(install);
      mkdirSync(empty);
      fakeBin(checkout);
      const opts = { configuredPath: null, packageRoot: install, cwd: checkout, env: { PATH: empty }, homedir: empty };
      expect(resolveReviewAcpBinPath(spec, opts).ok).toBe(false);
      const installed = fakeBin(install);
      expect(resolveReviewAcpBinPath(spec, opts)).toMatchObject({ ok: true, path: installed, status: 'installed-node-modules' });
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('the package root has no adapter → the cwd copy is still found', () => {
    const base = mkdtempSync(join(tmpdir(), 'acp-bin-order-'));
    try {
      mkdirSync(join(base, 'install'));
      const cwdBin = fakeBin(join(base, 'checkout'));
      const empty = join(base, 'empty');
      mkdirSync(empty);
      const r = resolveAcpBinPath(spec, { configuredPath: null, packageRoot: join(base, 'install'), cwd: join(base, 'checkout'), env: { PATH: empty }, homedir: empty });
      expect(r).toMatchObject({ ok: true, path: cwdBin, status: 'installed-node-modules' });
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
