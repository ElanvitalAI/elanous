import { describe, expect, test } from 'bun:test';
import { runCodeNode } from './code-node.js';

// 판정 표: 언어(js·python·밖) × inputSchema(충족·결핍·상속키) × 타임아웃 × exit(0·비0) × stdout(JSON·비JSON) × outputSchema(충족·결핍·상속키)
// 기대값은 독립 리터럴 — 제품 상수·렌더 함수를 재사용하지 않는다 (규칙 11 · GRAPH-CODE-NODE step0 노트)

const QUOTA_JS = `const fs = require('node:fs');
const i = JSON.parse(fs.readFileSync(0, 'utf8'));
process.stdout.write(JSON.stringify({ rotate: i.used + 5 >= i.cap }))`; // 판정 표: projected use가 cap에 닿으면 rotate — 55/60 경계 행은 rotate:true

const QUOTA_PY = `import sys, json
i = json.loads(sys.stdin.read())
print(json.dumps({ "rotate": i["used"] + 5 >= i["cap"] }))`;

describe('runCodeNode — 격리 코드 노드', () => {
  test('js — TA 장면 quota guard: 입력 {provider:glm, used:55, cap:60} → rotate:true', async () => {
    // 출처: #38806 판정 표 — 인위적 TA 장면 데이터(used 55 / cap 60)
    const result = await runCodeNode({ language: 'js', code: QUOTA_JS, input: { provider: 'glm', used: 55, cap: 60 } });
    expect(result.ok).toBe(true);
    if (!result.ok) return; // #38806 mustFix — was inverted: early return on ok left rotate:true as dead code.
    expect(result.output.rotate).toBe(true);
  });

  test('python — 같은 TA 장면 → rotate:true', async () => {
    // 출처: #38806 판정 표 — 인위적 TA 장면 데이터(used 55 / cap 60)
    const result = await runCodeNode({ language: 'python', code: QUOTA_PY, input: { provider: 'glm', used: 55, cap: 60 } });
    expect(result.ok).toBe(true);
    if (!result.ok) return; // #38806 mustFix — was inverted: early return on ok left rotate:true as dead code.
    expect(result.output.rotate).toBe(true);
  });

  test('js — 20초 대기 코드를 timeoutMs 500 으로 자름 → error:timeout', async () => {
    // 출처: #38806 판정 표 — 인위적 스커미시: 20s 대기 vs timeoutMs 500
    const result = await runCodeNode({ language: 'js', code: `setTimeout(() => { process.stdout.write('{}'); }, 20000);`, input: {}, timeoutMs: 500 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('timeout');
  });

  test('inputSchema [provider] 결핍 → error:input-schema (스폰 전 실패)', async () => {
    // 출처: #38806 판정 표 — input-schema 판정 장면 데이터(used 55 / cap 60)
    const result = await runCodeNode({ language: 'js', code: `process.stdout.write('{}')`, input: { used: 55, cap: 60 }, inputSchema: ['provider'] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('input-schema');
    expect(result.message).toContain('provider');
  });

  test('inputSchema — 상속 키 constructor 는 충족으로 치지 않는다(프로토타입 키 조회 방어)', async () => {
    const result = await runCodeNode({ language: 'js', code: `process.stdout.write('{}')`, input: {}, inputSchema: ['constructor'] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('input-schema');
  });

  test('js 코드 throw → error:exit + stderr 에 원문', async () => {
    const result = await runCodeNode({ language: 'js', code: `throw new Error('quota engine broken')`, input: {} });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('exit');
    expect(result.stderr ?? '').toContain('quota engine broken');
  });

  test('stderr is truncated to the configured 4000-character limit on exit', async () => {
    const result = await runCodeNode({ language: 'js', code: `process.stderr.write('x'.repeat(5000)); process.exitCode = 1` });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('exit');
    expect(result.stderr).toBe('x'.repeat(4000));
  });

  test('stdout 비JSON → error:stdout-parse', async () => {
    const result = await runCodeNode({ language: 'js', code: `process.stdout.write('not json')`, input: {} });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('stdout-parse');
  });

  test('outputSchema [rotate] 결핍 → error:output-schema', async () => {
    const result = await runCodeNode({ language: 'js', code: `process.stdout.write(JSON.stringify({ ok: 1 }))`, input: {}, outputSchema: ['rotate'] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('output-schema');
  });

  test('outputSchema — 상속 키 toString 은 충족으로 치지 않는다', async () => {
    const result = await runCodeNode({ language: 'js', code: `process.stdout.write('{}')`, input: {}, outputSchema: ['toString'] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('output-schema');
  });

  test('지원 밖 언어(bash) → error:language', async () => {
    const result = await runCodeNode({ language: 'bash' as 'js', code: 'echo hi', input: {} });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('language');
  });
});
