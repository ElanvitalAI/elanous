import { serverBunPolicy, serverBunShell } from '../../src/kit/server-bun/index.js';
import { expect, test } from 'bun:test';
import { checkImage, builderSetup, workerSetup } from './golden-worker.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadReadinessPolicy } from '../../src/kit/host-readiness/index.js';
import { scanSource } from '../ratchets/test-interference-patterns.js';

test('golden image refuses absent or unread scene tools', () => {
  const missing = checkImage('tool_typst=missing\ntool_pwsh=missing\n', 1, '0.4.29', 1000);
  expect(missing.failed).toContain('scene tool: typst');
  expect(missing.failed).toContain('scene tool: pwsh');
  const unknown = checkImage('', 1, '0.4.29', 1000);
  expect(unknown.failed).toContain('scene tool: typst');
  expect(unknown.failed).toContain('scene tool: pwsh');
  const present = checkImage('tool_typst=ok\ntool_pwsh=ok\n', 1, '0.4.29', 1000);
  expect(present.failed).not.toContain('scene tool: typst');
  expect(present.failed).not.toContain('scene tool: pwsh');
  expect(builderSetup()).toContain('pwsh -NoLogo -NoProfile -Command exit; typst --version');
});

test('worker onboarding repairs server Bun before installing dependencies', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'golden-bun-'));
  try {
    for (const f of loadReadinessPolicy().gateRuntimeFiles) {
      mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), 'tool');
    }
    const script = workerSetup(dir);
    const bun = serverBunShell(serverBunPolicy());
    expect(script).toContain(bun);
    expect(script.indexOf(bun)).toBeLessThan(script.indexOf('bun install --frozen-lockfile'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('golden worker test keeps readiness dependencies statically imported', () => {
  const source = readFileSync(import.meta.path, 'utf8');
  const dynamicImport = ['await', ' import('].join('');
  expect(source).not.toContain(dynamicImport);
});

test('interference scanner catches the original readiness import regression', () => {
  const file = 'scripts/dr/golden-scene-tools.test.ts';
  const source = readFileSync(import.meta.path, 'utf8');
  const staticImport = "import { loadReadinessPolicy } from '../../src/kit/host-readiness/index.js';";
  const testBody = "test('worker onboarding repairs server Bun before installing dependencies', async () => {";
  const originalImport = "  const { loadReadinessPolicy } = " + "await " + "import('../../src/kit/host-readiness/index.js');";
  const reverted = source.replace(staticImport, '').replace(testBody, `${testBody}\n${originalImport}`);
  expect(scanSource(source, file).map(v => v.form)).toEqual([]);
  expect(scanSource(reverted, file).map(v => v.form)).toEqual(['body-dynamic-import']);
});
