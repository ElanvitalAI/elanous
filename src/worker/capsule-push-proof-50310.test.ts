import { test, expect } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkShipHead, installCapsulePush, pushCheckPassed } from './capsule-pre-push.js';

test('pregate handover does not remember an incomplete push check', () => {
  const root = mkdtempSync(join(tmpdir(), 'push-pregate-proof-'));
  const saved = process.env.ELANOUS_CAPSULE_TYPECHECK;
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-q'); git('config', 'user.email', 'test@example.test'); git('config', 'user.name', 'Test');
    mkdirSync(join(root, 'scripts'));
    writeFileSync(join(root, 'scripts', 'ci-typecheck-changed.ts'), 'process.exit(0);\n');
    git('add', '.'); git('commit', '-qm', 'base');
    git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
    const dir = installCapsulePush(root)!;
    writeFileSync(join(root, 'change.ts'), 'export const value = 1;\n');
    git('add', '.'); git('commit', '-qm', 'work');
    const head = git('rev-parse', 'HEAD');
    process.env.ELANOUS_CAPSULE_TYPECHECK = 'pregate';
    checkShipHead(root, dir, head);
    const recorded = pushCheckPassed(dir, head);
    expect(recorded, `incomplete push check recorded: expected false, observed ${recorded}`).toBe(false);
  } finally {
    if (saved === undefined) delete process.env.ELANOUS_CAPSULE_TYPECHECK; else process.env.ELANOUS_CAPSULE_TYPECHECK = saved;
    rmSync(root, { recursive: true, force: true });
  }
});

test('parent recheck honors a rejecting previous pre-push hook', () => {
  const root = mkdtempSync(join(tmpdir(), 'push-proof-'));
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-q'); git('config', 'user.email', 'test@example.test'); git('config', 'user.name', 'Test');
    writeFileSync(join(root, 'file'), 'work'); git('add', 'file'); git('commit', '-qm', 'work');
    const head = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', head);
    mkdirSync(join(root, '.git', 'hooks'), { recursive: true });
    const previous = join(root, '.git', 'hooks', 'pre-push');
    writeFileSync(previous, '#!/bin/sh\nexit 1\n'); chmodSync(previous, 0o755);
    const dir = installCapsulePush(root)!;
    let rejected = false;
    try { checkShipHead(root, dir, head); } catch { rejected = true; }
    expect(rejected, `previous hook rejection: expected true, observed ${rejected}`).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
