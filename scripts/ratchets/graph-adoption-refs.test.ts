// GRAPH-ADOPTION-CHOKEPOINT b) — 저장소 코드·정책이 «그래프가 대체한다(ops.replaces)» 고 선언된 seat-state 운영 스크립트를 실행 대상으로
// 부르면 실패. «새 참조 0» 꼴의 금지 규칙(개수 상한 아님) · 허용 = graphs/policies/graph-adoption.yaml references.allow(file · script ·
// reason · cell · expires 필수) · 만료 지난 허용(관련 변경만) · 가리키는 참조가 사라진 허용(낡은 허용)도 실패.
// 왜: graphs/ops/direct-land.yaml(12-01)이 op-direct-land-v2.sh 를 대체한다고 선언했지만 열차·land graph 가 계속 옛 셸을 불러 live 런 0 이었다.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { listOpsWork } from '../../src/kit/ops-work/index.js';
import { adoptionChanges, expiryAlerts, GRAPH_ADOPTION_POLICY_PATH, loadGraphAdoptionPolicy, parseGraphAdoptionPolicy, refViolations, replacedScripts, repoFiles, scanScriptRefs } from '../../src/kit/ops-work/adoption.js';

const REPO = join(import.meta.dir, '../..');
const changes = { files: new Set(['src/a.ts']) };

describe('GRAPH-ADOPTION-REFS — replaced scripts are not called from the repo', () => {
  test('repo: no unallowed · no expired · no stale · no malformed allow row', () => {
    const policy = loadGraphAdoptionPolicy();
    const scripts = new Set(replacedScripts(listOpsWork(REPO)).keys());
    expect(scripts.has('op-direct-land-v2.sh')).toBe(true);
    const now = new Date();
    for (const alert of expiryAlerts(policy, now)) console.warn(`Warning: ${alert.detail}`);
    const v = refViolations(scanScriptRefs(repoFiles(REPO, policy), scripts, policy), policy, now, adoptionChanges(REPO));
    const lines = [
      ...v.unallowed.map(r => `새 참조 ${r.file}:${r.line} → ${r.script} (그래프 문을 부르거나 graph-adoption.yaml 허용 행 · 칸 · 만료)`),
      ...v.expired.map(a => `만료된 허용 ${a.file} → ${a.script} (${a.expires} · 칸 ${a.cell})`),
      ...v.stale.map(a => `낡은 허용 ${a.file} → ${a.script} — 참조가 사라졌다, 행을 지워라`),
      ...v.malformed,
    ];
    expect(lines).toEqual([]);
  }, 120_000); // 출처: #45164 pregate msb1 부하 실측 10.1s(전 저장소 읽기) > 기본 5s

  // a scene policy = the shipped policy with a scene allow list and roots (no new numbers — the shipped ones)
  const shipped = loadGraphAdoptionPolicy();
  const policy = { ...shipped, references: { ...shipped.references, roots: ['src'], skip: [/\.test\.ts$/u],
    allow: [{ file: 'src/a.ts', script: 'old.sh', reason: 'r', cell: 'C-1', expires: '2099-01-01' }], malformed: [] } };
  const scripts = new Set(['old.sh']);

  test('scene: adding a call to a replaced script fails the rule', () => {
    const files = [{ path: 'src/b.ts', text: "const cmd = join(seatState(), 'OP', 'tools', 'old.sh');\n" }];
    const v = refViolations(scanScriptRefs(files, scripts, policy), policy, new Date('2026-12-11'), changes);
    expect(v.unallowed.map(r => `${r.file}:${r.line}`)).toEqual(['src/b.ts:1']);
  });

  test('comments · the repo\'s own scripts/<x> · a YAML replaces item · test files are not calls', () => {
    const files = [
      { path: 'src/c.ts', text: "// was join(seatState(), 'OP', 'tools', 'old.sh')\n * seat-state old.sh\nrun('scripts/old.sh', tools)\n" },
      { path: 'src/g.yaml', text: "  replaces:\n    - '{seatState}/OP/tools/old.sh'\n# seat-state old.sh\n" },
      { path: 'src/d.test.ts', text: "join(seatState(), 'old.sh')\n" },
    ];
    expect(scanScriptRefs(files, scripts, policy)).toEqual([]);
  });

  test('a ` #` inside quotes is not a comment — the call after it still counts (review #45164 r1)', () => {
    const refs = scanScriptRefs([{ path: 'src/h.yaml', text: 'run: "x # y; {seatState}/OP/tools/old.sh"\n' }], scripts, policy);
    expect(refs.map(r => `${r.file}:${r.line}`)).toEqual(['src/h.yaml:1']);
  });

  test('an allowed call passes · past expiry fails · an allow row naming no call is stale', () => {
    const ref = scanScriptRefs([{ path: 'src/a.ts', text: "zsh(join(paths.tools, 'old.sh'))\n" }], scripts, policy);
    expect(refViolations(ref, policy, new Date('2026-12-11'), changes)).toEqual({ unallowed: [], stale: [], expired: [], malformed: [] });
    expect(refViolations(ref, policy, new Date('2099-01-02'), changes).expired.length).toBe(1);
    expect(refViolations(ref, policy, new Date('2099-01-02'), changes).unallowed.length).toBe(1);
    expect(refViolations([], policy, new Date('2026-12-11'), changes).stale.map(a => a.file)).toEqual(['src/a.ts']);
  });

  test('an allow row without reason / cell / expiry is malformed', () => {
    const text = readFileSync(GRAPH_ADOPTION_POLICY_PATH, 'utf8').replace(/^  allow:\n/mu, '  allow:\n    - { file: src/a.ts, script: old.sh }\n');
    expect(parseGraphAdoptionPolicy(text).references.malformed).toEqual(['allow[0] missing reason, cell, expires']);
  });
});
