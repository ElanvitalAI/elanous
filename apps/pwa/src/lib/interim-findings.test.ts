import { expect, test } from 'bun:test';
import { interimFindings } from './interim-findings';

const findings = '지금까지 확인한 것입니다. '.repeat(12);
test('findings that ended before the next look stay, a short next step does not take their place', () => {
  const text = `${findings}코드를 보겠습니다.`;
  expect(interimFindings({ text: findings }, findings.length)).toEqual({ interimText: findings.trim() });
  expect(interimFindings({ text, finalTextStart: findings.length, interimText: findings.trim() }, text.length)).toEqual({}); // the kept one is left as it is
  expect(interimFindings({ text: findings }, 0)).toEqual({}); // still being written
  expect(interimFindings({ text: findings }, undefined)).toEqual({});
});
