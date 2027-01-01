import { renderChatCard } from '../../../../apps/pwa/src/components/chat/blocks/winmac-card-scene.fixture';
import { outputCardFromToolOutput } from '../../../../apps/pwa/src/lib/output-card';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const base = {
  kind: 'rtcu.output-card@1', status: 'done', title: 'Two computers', app: 'Excel',
  result: 'File: budget "Q1".xlsx · E-ARTIFACT-REF',
  ref: { graph: 'chat', run: 'r1', node: 'hand' }, irreversible: [], buttons: [],
  evidence: { mode: 'dry-run', steps: 1, frameHashes: [], stopReason: 'done', startedAt: null, endedAt: null },
  replay: { label: 'See steps', href: 'elanous://rtcu-replay?run=r1' }, focus: { before: 'a', after: 'a', changed: false },
};
const windows = { os: 'windows', app: 'Excel', status: 'done' };
const mac = { os: 'macos', app: 'Keynote', status: 'done' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-CARD-IN-PLAIN-WORDS', title: 'Two-computer results in plain words',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    for (const [language, expected] of [
        ['en', ['The work finished.', 'Windows · Excel — Finished', 'Mac · Keynote — Finished', 'The Mac work did not finish. Check Details.', 'The work was applied but its record is missing. Check what happened; do not run it again.']],
        ['ko', ['작업이 끝났습니다.', 'Windows · Excel — 완료', 'Mac · Keynote — 완료', 'Mac 작업을 마치지 못했습니다. 자세히를 확인해 주세요.', '작업은 적용됐지만 기록이 없습니다. 다시 실행하지 말고 작업 내용을 확인해 주세요.']],
      ] as const) {
        for (const [name, event, result] of [
          ['finished', { ...base, legs: [windows, mac] }, expected[0]],
          ['partial', { ...base, status: 'needs-human', blocked: { what: 'Mac needs help', humanAction: 'Review the Mac.' }, legs: [windows, { ...mac, status: 'needs-human' }] }, expected[3]],
          ['failed', { ...base, status: 'failed', legs: [windows, { ...mac, status: 'failed' }], blocked: { what: 'Applied but not recorded', humanAction: 'Review the applied action and its missing record; do not repeat this run.' } }, expected[4]],
        ] as const) {
          const parsed = outputCardFromToolOutput(JSON.stringify(event));
          if (!parsed) { failures.push(`${language} ${name}: expected card accepted by chat, observed null`); continue; }
          const view = await renderChatCard(parsed, language);
          try {
          const section = view.root.findByProps({ 'data-elanous-output-card': true });
          const first = section.children.filter(child => typeof child !== 'string' && child.type !== 'details');
          check(`${language} ${name} result`, view.root.findByProps({ 'data-cross-os-result': true }).children.join(''), result);
          check(`${language} ${name} Windows`, first[1] && typeof first[1] !== 'string' ? first[1].children.join('') : null, expected[1]);
          if (name === 'finished') {
            check(`${language} Mac`, first[2] && typeof first[2] !== 'string' ? first[2].children.join('') : null, expected[2]);
            check(`${language} open result button`, first.filter(child => typeof child !== 'string' && child.type === 'button').length, 1);
          }
          const visible = JSON.stringify(first.map(child => typeof child === 'string' ? child : child.children));
          check(`${language} ${name} internal terminology hidden`, visible.includes('E-ARTIFACT-REF'), false);
          const detail = view.root.findByType('details');
          check(`${language} ${name} details closed`, !!detail.props.open, false);
          check(`${language} quoted filename`, detail.findByProps({ 'data-output-card-result': true }).children.join(''), 'File: budget "Q1".xlsx · E-ARTIFACT-REF');
          } finally { await view.dispose(); }
        }
        const single = outputCardFromToolOutput(JSON.stringify({ ...base, result: 'Only one Mac', legs: [mac] }));
        if (!single) failures.push(`${language} single Mac: expected card accepted by chat, observed null`);
        else {
          const view = await renderChatCard(single, language);
          try {
            check(`${language} single Mac unchanged`, view.root.findByProps({ 'data-output-card-result': true }).children.join(''), 'Only one Mac');
            check(`${language} single Mac not two-computer`, view.root.findAllByProps({ 'data-cross-os-result': true }).length, 0);
          } finally { await view.dispose(); }
        }
      }
    ctx.recorder.event('chat-card-checks', { failures: failures.length });
    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
  },
}];
