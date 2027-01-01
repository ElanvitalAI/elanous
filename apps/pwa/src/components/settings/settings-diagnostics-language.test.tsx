import { expect, test } from 'bun:test';
import { screenWords } from '@/lib/screen-words';
import { localizedAuthReason, localizedDiagnostic, localizedHeader } from './SettingsPanel';

const ko = (text: string, values?: Readonly<Record<string, string | number>>) => screenWords(text, true, values);

test('auth trace reasons and headers are localized, and an unknown header word is shown as it came', () => {
  expect(localizedAuthReason('bearer-mismatch', ko)).toBe('인증 토큰이 일치하지 않음');
  expect(localizedAuthReason('future-internal-reason', ko)).toBe('알 수 없는 인증 이유');
  expect(localizedHeader(null, ko)).toBe('제공되지 않음');
  expect(localizedHeader('same-origin', ko)).toBe('같은 출처');
  expect(localizedHeader('future-header-value', ko)).toBe('future-header-value');
});

test('dynamic failures become stable localized sentences, never internal identifiers', () => {
  expect(localizedDiagnostic('HTTP 503', ko)).toBe('요청이 상태 503로 실패했습니다.');
  expect(localizedDiagnostic('health.ok=false', ko)).toBe('서비스가 사용할 수 없는 응답을 보냈습니다.');
  expect(localizedDiagnostic('auth-trace', ko)).toBe('서비스에 연결하지 못했습니다.');
});

test('provider capabilities use localized labels and unknown keys do not become copy', () => {
  expect(ko('skills')).toBe('기능 사용');
  expect(ko('multiHostFanout')).toBe('여러 호스트 분산');
  expect(ko('unknown-capability')).toBe('unknown-capability');
  expect(ko('Can only read')).toBe('읽기만 가능');
});
