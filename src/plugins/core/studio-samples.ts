import type { StudioDeclaration, StudioSample } from './studio.js';

/** Offline run of a studio's starting work. Pure: no network, credentials, files or live actions. A studio with no rule here fails closed. */
export function runStudioSample(studioId: string, input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('입력은 JSON 객체여야 합니다.');
  const v = input as Record<string, unknown>;
  if (studioId === 'atelier') {
    for (const field of ['title', 'date', 'description', 'color']) {
      if (typeof v[field] !== 'string') throw new Error(`${field}에 글자를 입력하세요.`);
    }
    if (!/^#[0-9a-f]{6}$/i.test(v.color as string)) throw new Error('color는 #과 여섯 자리 색상이어야 합니다.');
    return { title: v.title, date: v.date, description: v.description, color: v.color };
  }
  throw new Error(`${studioId}: 이 스튜디오에는 오프라인 견본 실행이 없습니다.`);
}

/** Fresh copies, so editing one work never changes the declaration or another work. */
export function samplesOf(studio: Pick<StudioDeclaration, 'samples'> | undefined): StudioSample[] {
  return (studio?.samples ?? []).map(s => ({ ...s, name: { ...s.name }, input: JSON.parse(JSON.stringify(s.input)) as Record<string, unknown> }));
}
