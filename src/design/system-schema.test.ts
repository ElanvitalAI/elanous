import { describe, expect, test } from 'bun:test';
import { createCustomSystemFromPalette } from './custom-system-create.js';
import { BUNDLED_TOKEN_SCHEMA, DEFAULT_BASE_SYSTEM, readBundledSchema } from './system-schema.js';
import { defaultDesignSystemsDir } from './design-systems.js';

describe('BUNDLED_TOKEN_SCHEMA', () => {
  test('번들 시스템 폴더의 토큰 이름 교집합과 같고 순서가 같다', () => {
    const measured = readBundledSchema(defaultDesignSystemsDir());
    expect(measured).toEqual([...BUNDLED_TOKEN_SCHEMA]);
    expect(measured.length).toBe(BUNDLED_TOKEN_SCHEMA.length);
    expect(measured.length).toBeGreaterThan(50);
  });

  test('기본 base 는 minimal 이다', () => {
    expect(DEFAULT_BASE_SYSTEM).toBe('minimal');
  });
});

describe('ED4 palette authoring', () => {
  const id = 'palette-contract';
  const create = (colors: string[]) => createCustomSystemFromPalette({ id, colors }, {
    libraryDirectory: () => 'unused',
    takenIds: () => new Set(),
    save: () => ({ dir: 'unused' }),
  });

  test('maps all roles into bundled CSS slots deterministically', async () => {
    const colors = ['#eee', '#111', '#ff0000', '#335588', '#678'];
    const first = await create(colors);
    const second = await create([...colors].reverse());
    expect(first).toEqual(second);
    if (!first.ok) throw new Error(first.detail);
    expect(first.system.tokensCss).toContain('--surface: #eeeeee');
    expect(first.system.tokensCss).toContain('--fg: #111111');
    expect(first.system.tokensCss).toContain('--accent: #ff0000');
    expect(first.system.tokensCss).toContain('--accent-active: #335588');
    expect(first.system.tokensCss).toContain('--border: #667788');
    expect(first.warnings).toEqual([]);
  });

  test('warns on insufficient body contrast', async () => {
    const result = await create(['#777', '#888']);
    if (!result.ok) throw new Error(result.detail);
    expect(result.warnings).toEqual([expect.stringMatching(/fg on surface.*1\.26.*4\.5.*WCAG AA/)]);
  });

  test('refuses empty and mixed-invalid palettes with a reason', async () => {
    expect(await create([])).toMatchObject({ ok: false, detail: expect.stringMatching(/empty/i) });
    expect(await create(['#fff', 'red'])).toMatchObject({ ok: false, detail: expect.stringMatching(/HEX/) });
  });
});
