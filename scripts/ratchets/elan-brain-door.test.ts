import { describe, expect, test, setDefaultTimeout } from 'bun:test';
// 출처: PREGATE-RED 44577·44564·44576 (12-09) — repo 전체 스캔 래칫이 부하 호스트에서 5.7~11s · bun 기본 5s 거짓 RED · 동작 무변경 · 상한만
setDefaultTimeout(60_000);
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { countSource, growth, readBaseline, scanRepo, shrink } from './elan-brain-door';

describe('elan brain door', () => {
  test('counts forbidden non-comment lines, once per line', () => {
    expect(countSource(`import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { GoogleGenAI } from '@google/genai';
const g = require('@google/generative-ai');
import { streamLLM } from '../../llm.js';
const llm = require('../../llm.ts');
streamLLM(x); getProvider(y);
spawn('claude', []);
spawnSync('codex', []);
Bun.spawn(['gemini', 'x']);
execFile('agy', []);
execSync('claude --help');`)).toBe(12);
  });
  test('ignores comments, different modules, and different commands', () => {
    expect(countSource(`// streamLLM(x)
/*
getProvider(x)
spawn('claude', [])
*/
const x = 1; // require('openai')
import { x } from '../../llm/acp-llm/index.js';
spawn('claudette', []);
exec('gemini-helper');
agentVoiceLlm(x);`)).toBe(0);
  });
  test('growth and shrink never grant new allowance', () => {
    expect(growth({ 'a.ts': 3, 'new.ts': 1 }, { 'a.ts': 2 })).toEqual(['a.ts 3 > 2', 'new.ts 1 > 0']);
    expect(shrink({ 'a.ts': 1, 'new.ts': 4 }, { 'a.ts': 2, 'gone.ts': 1 })).toEqual({ 'a.ts': 1 });
  });
  test('scans all four scopes and exempts only the door and tests', () => {
    const root = mkdtempSync(join(tmpdir(), 'brain-door-'));
    const put = (name: string, text: string) => { const path = join(root, name); mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text); };
    put('src/kit/elan-resident/live.ts', "getProvider('x')");
    put('src/kit/elan-resident/other.ts', "spawn('claude', [])");
    put('src/kit/elan-organ/nested/other.ts', "import x from 'openai'");
    put('src/kit/stall-elan/other.ts', 'streamLLM(x)');
    put('src/loop-agent/v5/other.ts', "require('../../llm.js')");
    put('src/loop-agent/v5/other.test.ts', 'streamLLM(x)');
    put('src/loop-agent/outside.ts', 'streamLLM(x)');
    expect(scanRepo(root)).toEqual({
      'src/kit/elan-organ/nested/other.ts': 1,
      'src/kit/elan-resident/other.ts': 1,
      'src/kit/stall-elan/other.ts': 1,
      'src/loop-agent/v5/other.ts': 1,
    });
  });
  test('tree does not grow beyond the YAML baseline', () => {
    const base = readBaseline();
    expect(base.schema).toBe(1);
    expect(growth(scanRepo(), base.counts)).toEqual([]);
    expect(base.counts['src/kit/elan-resident/live.ts']).toBeUndefined();
  });
});
