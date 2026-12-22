import { windowsTextBackend, type WindowsTextPort } from '../../../../apps/desktop/src/windows-text-input.js';
import { winGateBackend, type TargetBinding } from '../../../../apps/desktop/src/computer-use-engine.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sentences = ['안녕하세요.', '오늘 회의를 준비합니다.', '문서를 저장했습니다.', '다음 일정을 확인하세요.',
  '표에 숫자 123을 입력합니다.', '한글과 English를 함께 씁니다.', '괄호(내용)를 확인합니다.',
  '서울의 날씨가 맑습니다.', '검토 후 답변 부탁드립니다.', '감사합니다!'];
const binding: TargetBinding = { app: 'fixture-editor', pid: 42, startedAt: 'fixture', windows: [], frontmost: true, elevated: false };
export function fixture(api = false, reject = false) {
  let value = ''; let ime = true;
  const calls: string[] = [];
  const port: WindowsTextPort = {
    async inspect() { return { token: 'fixture-field', value, start: value.length, end: value.length, imeOpen: ime }; },
    async setValue(_field, text) { calls.push('uia'); if (api) value = text; return api; },
    async setIme(_field, open) { calls.push(`ime:${open}`); ime = open; },
    async sendUnicode(_field, text) {
      calls.push('unicode');
      if (reject) return 0;
      value += ime ? 'composition-corrupted' : text;
      return text.length * 2;
    },
    async readValue() { calls.push('verify'); return value; },
  };
  return { port, calls, value: () => value, ime: () => ime };
}
function desktopBackend(port: WindowsTextPort, record: (kind: string, data: Record<string, unknown>) => void) {
  return winGateBackend({ bind: async () => binding, refresh: async () => binding, secureDesktop: async () => false }, {
    backend: windowsTextBackend(port, record), gate: () => ({ open: true }), record,
    permissions: { policy: { enabled: false, signers: [], programFiles: [] }, probe: {
      build: () => 22631, broker: () => null, signer: () => null, uiAccess: () => false,
      protocol: () => null, microphone: () => 'Allow',
    } },
  });
}
export const command = (text: string) => ({ cmdId: 'fixture-command', line: `type "${text}"`, verb: 'type', mode: 'drive', targetApp: binding.app });
export { binding };
export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-RTCU-WIN-KOREAN-IME-INPUT-PROOF', title: 'Ten Korean sentences survive active IME',
    async run(ctx) {
      let matched = 0;
      for (const text of sentences) {
        const f = fixture();
        const result = await desktopBackend(f.port, ctx.recorder.event).apply(command(text), new AbortController().signal, binding);
        if (result.applied && f.value() === text && f.ime()) matched++;
      }
      ctx.recorder.event('hand.windows.text.proof', { matched, total: sentences.length, carrier: 'synthetic' });
      return matched === 10 ? { ok: true } : simWorldFailure(`Expected 10 exact fields, observed ${matched}`);
    },
  },
  {
    id: 'RTCU-WIN-IME-ASCII-RESTORE', title: 'Hangul mode closes for ASCII and is restored',
    async run(ctx) {
      const f = fixture();
      const result = await desktopBackend(f.port, ctx.recorder.event).apply(command('Office 123'), new AbortController().signal, binding);
      return result.applied && f.value() === 'Office 123' && f.ime()
        && f.calls.join(',') === 'uia,ime:false,unicode,verify,ime:true'
        ? { ok: true } : simWorldFailure('ASCII input or IME restoration differed');
    },
  },
  {
    id: 'RTCU-WIN-IME-REJECT-FALLBACK', title: 'Rejected Unicode hands off without replay or paste',
    async run(ctx) {
      const f = fixture(false, true);
      const rows: string[] = [];
      const result = await desktopBackend(f.port, (kind, data) => { rows.push(kind); ctx.recorder.event(kind, data); })
        .apply(command('입력'), new AbortController().signal, binding);
      return !result.applied && result.reason === 'needs-human:input-rejected-or-partial'
        && f.value() === '' && f.ime() && rows.includes('hand.windows.text.fallback')
        ? { ok: true } : simWorldFailure('Rejected input must produce a human fallback row');
    },
  },
];
