import { afterEach, expect, test } from 'bun:test';
import { copyFileSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stageCards } from './stage-cards.js';

test('reads the card budget from the runtime policy root', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-rules-runtime-'));
  try {
    const policies = join(root, 'graphs', 'policies');
    mkdirSync(policies, { recursive: true });
    writeFileSync(join(policies, 'app-rules.json'), '{"maxBlockBytes":0}');
    const child = spawnSync(process.execPath, ['-e', `import { stageCards } from ${JSON.stringify(join(import.meta.dir, 'stage-cards.ts'))}; console.log(JSON.stringify(stageCards('architecture', 'small app')));`], {
      cwd: root, env: { ...process.env, ELANOUS_RUNTIME_ROOT: root, ELANOUS_SYSTEM_ARCH_PACK: '' }, encoding: 'utf8',
    });
    expect(child.status).toBe(0);
    expect(JSON.parse(child.stdout)).toEqual({ block: '', ids: [], missing: [] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('uses the code package policy when the inherited runtime lacks it', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-rules-missing-runtime-'));
  try {
    const child = spawnSync(process.execPath, ['-e', `import { stageCards } from ${JSON.stringify(join(import.meta.dir, 'stage-cards.ts'))}; console.log(JSON.stringify(stageCards('architecture', 'small app').ids));`], {
      cwd: root, env: { ...process.env, ELANOUS_RUNTIME_ROOT: root, ELANOUS_SYSTEM_ARCH_PACK: '' }, encoding: 'utf8',
    });
    expect(child.status).toBe(0);
    expect(JSON.parse(child.stdout)).toEqual(['system-design-baseline-01', 'system-design-scale-levels-01', 'system-design-data-model-01']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('older runtime without the policy uses the policy shipped with this code', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-rules-old-runtime-'));
  try {
    const child = spawnSync(process.execPath, ['-e', `import { stageCards } from ${JSON.stringify(join(import.meta.dir, 'stage-cards.ts'))}; console.log(JSON.stringify(stageCards('architecture', 'small app').ids));`], {
      cwd: root, env: { ...process.env, ELANOUS_RUNTIME_ROOT: root, ELANOUS_SYSTEM_ARCH_PACK: '' }, encoding: 'utf8',
    });
    expect(child.status).toBe(0);
    expect(JSON.parse(child.stdout)).toEqual(['system-design-baseline-01', 'system-design-scale-levels-01', 'system-design-data-model-01']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a malformed runtime policy fails rather than falling back', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-rules-invalid-runtime-'));
  try {
    const policies = join(root, 'graphs', 'policies');
    mkdirSync(policies, { recursive: true });
    writeFileSync(join(policies, 'app-rules.json'), '{"maxBlockBytes":"unknown"}');
    const child = spawnSync(process.execPath, ['-e', `await import(${JSON.stringify(join(import.meta.dir, 'stage-cards.ts'))});`], {
      cwd: root, env: { ...process.env, ELANOUS_RUNTIME_ROOT: root }, encoding: 'utf8',
    });
    expect(child.status).not.toBe(0);
    expect(child.stderr).toContain('Invalid app-rules maxBlockBytes');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('broken runtime policy JSON is rejected instead of silently falling back', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-rules-broken-runtime-'));
  try {
    const policies = join(root, 'graphs', 'policies');
    mkdirSync(policies, { recursive: true });
    writeFileSync(join(policies, 'app-rules.json'), '{broken');
    const child = spawnSync(process.execPath, ['-e', `await import(${JSON.stringify(join(import.meta.dir, 'stage-cards.ts'))});`], {
      cwd: root, env: { ...process.env, ELANOUS_RUNTIME_ROOT: root }, encoding: 'utf8',
    });
    expect(child.status).not.toBe(0);
    expect(child.stderr).toContain('SyntaxError');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('missing installed policy falls back to the shipped budget; malformed policy fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-rules-missing-'));
  const script = `import { stageCards } from ${JSON.stringify(join(import.meta.dir, 'stage-cards.ts'))}; console.log(JSON.stringify(stageCards('architecture', 'small app').ids));`;
  const run = () => spawnSync(process.execPath, ['-e', script], { cwd: root, env: { ...process.env, ELANOUS_RUNTIME_ROOT: root, ELANOUS_SYSTEM_ARCH_PACK: '' }, encoding: 'utf8' });
  try {
    const missing = run();
    expect(missing.status).toBe(0);
    expect(JSON.parse(missing.stdout)).toEqual(['system-design-baseline-01', 'system-design-scale-levels-01', 'system-design-data-model-01']);
    mkdirSync(join(root, 'graphs', 'policies'), { recursive: true });
    writeFileSync(join(root, 'graphs', 'policies', 'app-rules.json'), '{"maxBlockBytes":"invalid"}');
    expect(run().status).not.toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('malformed installed JSON does not fall back to the shipped policy', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-rules-invalid-json-'));
  try {
    const policies = join(root, 'graphs', 'policies');
    mkdirSync(policies, { recursive: true });
    writeFileSync(join(policies, 'app-rules.json'), '{broken');
    const module = JSON.stringify(join(import.meta.dir, 'stage-cards.ts'));
    const child = spawnSync(process.execPath, ['-e', `import { stageCards } from ${module}; stageCards('architecture', 'small app');`], {
      cwd: root, env: { ...process.env, ELANOUS_RUNTIME_ROOT: root, ELANOUS_SYSTEM_ARCH_PACK: '' }, encoding: 'utf8',
    });
    expect(child.status).not.toBe(0);
    expect(child.stderr).toContain('JSON');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('missing policy does not prevent import but still fails when cards are requested', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-rules-no-policy-'));
  try {
    // Model a broken installation with neither an installed nor a shipped policy.
    const isolatedSrc = join(root, 'src');
    mkdirSync(join(isolatedSrc, 'app-rules'), { recursive: true });
    copyFileSync(join(import.meta.dir, 'stage-cards.ts'), join(isolatedSrc, 'app-rules', 'stage-cards.ts'));
    symlinkSync(join(import.meta.dir, '..', 'debug'), join(isolatedSrc, 'debug'), 'dir');
    symlinkSync(join(import.meta.dir, '..', 'kit'), join(isolatedSrc, 'kit'), 'dir');
    mkdirSync(join(isolatedSrc, 'instance'), { recursive: true });
    copyFileSync(join(import.meta.dir, '..', 'instance', 'cli-bin.ts'), join(isolatedSrc, 'instance', 'cli-bin.ts'));
    symlinkSync(join(import.meta.dir, '..', 'instance', 'resolve.ts'), join(isolatedSrc, 'instance', 'resolve.ts'));
    const module = JSON.stringify(join(isolatedSrc, 'app-rules', 'stage-cards.ts'))
    const env = { ...process.env, ELANOUS_RUNTIME_ROOT: root, ELANOUS_SYSTEM_ARCH_PACK: '' };
    const imported = spawnSync(process.execPath, ['-e', `import ${module}; console.log('imported');`], { env, encoding: 'utf8' });
    expect(imported.status).toBe(0);
    expect(imported.stdout.trim()).toBe('imported');
    const requested = spawnSync(process.execPath, ['-e', `import { stageCards } from ${module}; stageCards('architecture', 'app');`], { env, encoding: 'utf8' });
    expect(requested.status).not.toBe(0);
    expect(requested.stderr).toContain('ENOENT');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('invalid numeric budgets fail on import without becoming unlimited', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-rules-invalid-number-'));
  try {
    const policies = join(root, 'graphs', 'policies');
    mkdirSync(policies, { recursive: true });
    for (const value of [-1, 0.5, null]) {
      writeFileSync(join(policies, 'app-rules.json'), JSON.stringify({ maxBlockBytes: value }));
      const child = spawnSync(process.execPath, ['-e', `await import(${JSON.stringify(join(import.meta.dir, 'stage-cards.ts'))});`], {
        env: { ...process.env, ELANOUS_RUNTIME_ROOT: root }, encoding: 'utf8',
      });
      expect(child.status).not.toBe(0);
      expect(child.stderr).toContain('Invalid app-rules maxBlockBytes');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a null runtime policy is rejected with the policy validation error', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-rules-null-policy-'));
  try {
    const policies = join(root, 'graphs', 'policies');
    mkdirSync(policies, { recursive: true });
    writeFileSync(join(policies, 'app-rules.json'), 'null');
    const child = spawnSync(process.execPath, ['-e', `await import(${JSON.stringify(join(import.meta.dir, 'stage-cards.ts'))});`], {
      env: { ...process.env, ELANOUS_RUNTIME_ROOT: root }, encoding: 'utf8',
    });
    expect(child.status).not.toBe(0);
    expect(child.stderr).toContain('Invalid app-rules maxBlockBytes');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const original = process.env.ELANOUS_SYSTEM_ARCH_PACK;
afterEach(() => { if (original === undefined) delete process.env.ELANOUS_SYSTEM_ARCH_PACK; else process.env.ELANOUS_SYSTEM_ARCH_PACK = original; });
test('small app and opening rush receive bounded cards from shipped pack', () => {
  delete process.env.ELANOUS_SYSTEM_ARCH_PACK;
  const small = stageCards('architecture', '예약 앱 하나 만들어 줘');
  expect(small.ids).toEqual(['system-design-baseline-01', 'system-design-scale-levels-01', 'system-design-data-model-01']);
  expect(small.block).toContain('Add this part only when:');
  const rush = stageCards('architecture', '선착순 콘서트 예매 앱 누구나 · 순간 폭주');
  expect(rush.ids).toEqual(['system-design-baseline-01', 'system-design-scale-levels-01', 'system-design-data-model-01', 'component-queue', 'component-cache', 'cache-cold-start-01', 'hold-with-expiry-01']);
});
test('off adds nothing; missing pack is named instead of throwing', () => {
  process.env.ELANOUS_SYSTEM_ARCH_PACK = 'off';
  expect(stageCards('architecture', '순간 폭주')).toEqual({ block: '', ids: [], missing: [] });
  delete process.env.ELANOUS_SYSTEM_ARCH_PACK;
  const root = mkdtempSync(join(tmpdir(), 'missing-app-rules-'));
  try { const result = stageCards('architecture', '예약 앱', root); expect(result.ids).toEqual([]); expect(result.missing).toEqual(['system-design-baseline-01', 'system-design-scale-levels-01', 'system-design-data-model-01']); }
  finally { rmSync(root, { recursive: true, force: true }); }
});

test('stage policy selects only named cards and rejects unknown stages', () => {
  delete process.env.ELANOUS_SYSTEM_ARCH_PACK;
  for (const stage of ['assumptions', 'architecture', 'file-plan']) {
    expect(stageCards(stage, '예약 앱 하나 만들어 줘').ids).toEqual([
      'system-design-baseline-01', 'system-design-scale-levels-01', 'system-design-data-model-01',
    ]);
    expect(stageCards(stage, '순간 폭주').ids).toHaveLength(5);
  }
  expect(stageCards('unknown', '순간 폭주').ids).toEqual([]);
});
