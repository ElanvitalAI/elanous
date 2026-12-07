// TEST-UNIVERSE-NO-OPS-ELN — 시험 우주 entry 가 설치본 eln 을 직접 부르지 않는다(실측 2회차 회귀).
// 부모가 격리 state-dir(운영 뿌리가 아닌 뿌리)을 정하면 단일 입구(elanousInvocation)가 executable 을
// 버리고 부모 트리 bin/elanous.mjs ⊕ --config-dir <root> 로 갈아탄다 — 설치본 부트가 운영 우주로
// 가는 길을 구조로 막아 시험 중 운영 대기열·예산을 읽는 일이 없게 한다.
// 운영 우주에서의 설치본 호출은 종전과 동일(무변경 계약).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { elanousInvocation } from './spawn-elanous.js';
import { prodInstanceRoot } from './resolve.js';

describe('TEST-UNIVERSE-NO-OPS-ELN — 격리 우주는 설치본 eln 을 부르지 않는다', () => {
  const scratch = (prefix: string): string => mkdtempSync(join(tmpdir(), prefix));

  test('격리 state-dir ⊕ executable → 트리 bin ⊕ --config-dir 로 갈아탐', () => {
    const root = scratch('tu-noops-iso-');
    try {
      const inv = elanousInvocation(['mission', 'run', '--json'], { executable: 'eln', stateDir: root });
      expect(inv.command).toBe(process.execPath);
      expect(String(inv.args[0])).toContain('bin/elanous.mjs');
      expect(inv.args.slice(1, 3)).toEqual(['--config-dir', root]);
      expect(inv.args.slice(3)).toEqual(['mission', 'run', '--json']);
      expect(inv.env.ELANOUS_STATE_DIR).toBe(root);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('격리 우주 도장은 운영 뿌리가 아니다 — 자식이 운영 우주로 붙지 않는다', () => {
    const root = scratch('tu-noops-stamp-');
    try {
      const inv = elanousInvocation(['work', 'next'], { executable: 'eln', stateDir: root, env: { ...process.env } });
      expect(inv.env.ELANOUS_STATE_DIR).toBe(root);
      expect(inv.env.ELANOUS_STATE_DIR).not.toBe(prodInstanceRoot());
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('운영 우주의 설치본 호출은 종전대로 존중한다(무변경)', () => {
    const inv = elanousInvocation(['msg', 'list'], { executable: 'eln', stateDir: prodInstanceRoot() });
    expect(inv.command).toBe('eln');
    expect(inv.args).toEqual(['msg', 'list']);
  });

  test('executable 없는 기본 호출은 트리 bin 그대로 — --config-dir 없음', () => {
    const root = scratch('tu-noops-bin-');
    try {
      const inv = elanousInvocation(['where', '--json'], { stateDir: root });
      expect(inv.command).toBe(process.execPath);
      expect(String(inv.args[0])).toContain('bin/elanous.mjs');
      expect(inv.args.includes('--config-dir')).toBe(false);
      expect(inv.args.slice(1)).toEqual(['where', '--json']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
