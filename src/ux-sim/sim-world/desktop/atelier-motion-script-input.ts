import { createDirector } from '../../../kit/atelier-storyboard/director.js';
import { directorPolicy, type BrainPort } from '../../../kit/atelier-storyboard/brain-codex.js';
import { parseSkillOutput } from '../../../ad-pipeline/skill-bridge.js';
import { parseShotlist, shots } from '../../../kit/atelier-storyboard/shotlist.js';
import type { SimWorldScenario } from '../types.js';

const note = 'Published launch note: show the new bottle in warm morning light.';
const brief = {
  goal: note,
  seconds: 15 as const,
  aspect: '9:16',
  photo: 'product.png',
  brand: null,
  locale: 'en' as const,
};

function shot(index: number, valid = true) {
  return `### Shot ${index}
## 장르 식별
Product launch

## 5축 분석 (한국어)
**① 톤·감정**: confident / inviting
**③ 구조**: ${index === 1 ? 'hook' : index === 3 ? 'climax' : 'buildup'}
**④ 후킹 포인트**: The bottle catches the morning light
**⑤ 시네마틱 디테일**:
  - 카메라: push-in / close-up
  - 렌즈: 50mm
  - 조명: warm morning light
  - 색감: honey gold
  - 텍스처: fine grain

## English Prompt (Higgsfield-ready)
${note} Shot ${index}: preserve the product lettering.

## Higgsfield 설정
${valid ? `- **모델**: higgsfield-model-${index}\n` : ''}- **Aspect ratio**: 9:16
- **Duration**: 5s
- **Audio**: No
`;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-MOTION-SCRIPT-INPUT',
  title: 'Published note to Higgsfield screenplay and reviewed shotlist',
  brainPath: { door: 'scripted', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const markdown = [shot(1), shot(2), shot(3), shot(4, false)].join('\n');
    const brain: BrainPort = async () => ({ status: 'ready', text: markdown });
    const outcome = await createDirector({ brain, policy: directorPolicy }).direct(
      brief,
      [{ provider: 'higgsfield', source: 'own-key', rate: null }],
      new AbortController().signal,
    );
    if (outcome.status !== 'directed') return { ok: false, diff: `director status: ${outcome.status}` };

    const boardCheck = parseShotlist(outcome.board);
    const parsed = parseSkillOutput(markdown);
    const boardShots = shots(outcome.board);
    const failures: string[] = [];
    if (!boardCheck.ok) failures.push(`shotlist@1: ${boardCheck.errors.join(', ')}`);
    if (boardShots.length !== 3) failures.push(`usable shots: expected 3, got ${boardShots.length}`);
    if (boardShots.some((item) => item.capture?.kind !== 'generated')) failures.push('every promoted shot must carry generated capture provenance');
    if (!boardShots.every((item) => item.capture?.reasons.includes('skill-bridge: PASS'))) failures.push('skill-bridge PASS provenance missing');
    if (!parsed.excludedShots?.some((item) => item.index === 4 && item.reason.includes('모델'))) failures.push('failed block exclusion reason missing');
    if (!outcome.humanConfirmationRequired) failures.push('human confirmation marker missing');
    if (!boardShots.every((item) => item.prompt?.includes(note))) failures.push('published note did not reach screenplay prompts');

    ctx.recorder.event('atelier.motion_script_input', {
      publishedNote: note,
      parse: 'PASS',
      shotlist: boardCheck.ok ? 'shotlist@1' : 'invalid',
      promotedShots: boardShots.length,
      excluded: outcome.excludedShots ?? [],
      humanConfirmationRequired: outcome.humanConfirmationRequired === true,
      sources: boardShots.map((item) => item.capture?.kind),
    });
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
