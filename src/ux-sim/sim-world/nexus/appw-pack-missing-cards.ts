// APPW-PACK-MISSING-CARDS — The architecture pack gets the cards it lacks: containers, an empty cache at opening, a hold that ends by itself, workers and partitions
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dispatchInstalledPackQuery } from '../../../boot/installed-pack-query.js';
import { validateKnowledgePack } from '../../../knowledge/write.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PACK_ROOT = fileURLToPath(new URL('../../../../packs/system-architecture-public/', import.meta.url));
const PACK_ID = 'pack:system-architecture-public@0.2.1';
const ONLY_WHEN = 'add this only when:';
const REQUIRED_FIELDS = ['적용 시점:', '용량 단계:', 'GCP 대응:', '비용 축:'] as const;
const EXPECTED_CARDS = [
  ['container-image-01.json', '컨테이너 패키징과 조건부 오케스트레이션'],
  ['cache-cold-start-01.json', '선착순 예매의 빈 캐시와 공동 로딩'],
  ['hold-with-expiry-01.json', '선착순 예매 좌석의 만료 홀드와 단일 판매'],
  ['request-vs-after-01.json', '요청 안에 남길 결제와 주문'],
  ['partition-workers-01.json', '파티션을 넘지 않는 워커 수'],
] as const;

function failure(expected: string, observed: unknown) {
  const detail = `${expected}; observed ${JSON.stringify(observed)}`;
  return simWorldFailure(detail, detail);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPW-PACK-MISSING-CARDS',
  title: 'The architecture pack gets the cards it lacks: containers, an empty cache at opening, a hold that ends by itself, workers and partitions',
  async run(ctx) {
    const ask = (question: string) => dispatchInstalledPackQuery({ pack_id: PACK_ID, question });
    const primary = await ask('선착순 예매 좌석 중복');
    const primaryHits = primary.pack_hits ?? [];
    const hold = primaryHits.find(hit => hit.title === '선착순 예매 좌석의 만료 홀드와 단일 판매');
    const coldCache = primaryHits.find(hit => hit.title === '선착순 예매의 빈 캐시와 공동 로딩');
    const c1 = primary.reason === undefined
      && !!hold && hold.body.includes(ONLY_WHEN)
      && !!coldCache && coldCache.body.includes(ONLY_WHEN);
    if (!c1) return failure('C1 expected the hold and cold-cache cards with an only-when signal', {
      reason: primary.reason,
      hits: primaryHits.map(hit => ({ title: hit.title, hasOnlyWhen: hit.body.includes(ONLY_WHEN) })),
    });

    const { manifest, pack } = validateKnowledgePack(PACK_ROOT);
    const cardFiles = EXPECTED_CARDS.map(([file, title]) => {
      const card = JSON.parse(readFileSync(join(PACK_ROOT, 'content', file), 'utf8')) as Record<string, unknown>;
      const body = typeof card.body === 'string' ? card.body : '';
      const lines = body.split('\n');
      const fieldLines = Object.fromEntries(REQUIRED_FIELDS.map(field => [field, lines.filter(line => line.startsWith(field))]));
      const fields = REQUIRED_FIELDS.every(field => {
        const matches = fieldLines[field] as string[];
        return matches.length === 1 && matches[0].slice(field.length).trim().length > 0;
      });
      const finalLine = lines.at(-1) ?? '';
      const finalTest = finalLine.startsWith('결정과 반증: ')
        && finalLine.slice('결정과 반증: '.length).trim().length > 0
        && finalLine.endsWith('시험한다.');
      return {
        file,
        title,
        listed: manifest.content.some(entry => entry.path === `content/${file}`),
        oneSource: Object.keys(card).filter(key => key === 'source').length === 1
          && typeof card.source === 'string'
          && card.source.trim().length > 0
          && card.source.startsWith('https://'),
        fields,
        fieldLines,
        onlyWhen: body.includes(ONLY_WHEN),
        finalLine,
        finalTest,
      };
    });
    const e1 = pack.cards.length === 84 && cardFiles.length === 5 && cardFiles.every(card => card.listed && card.oneSource && card.fields && card.onlyWhen && card.finalTest);
    if (!e1) return failure('E1 expected five registered KPACK1 cards with four fields, one source, only-when signal, and final test', {
      packCards: pack.cards.length,
      cardFiles,
    });

    const questions = ['선착순 예매 좌석 중복', '결제 주문 요청', '워커 파티션'];
    const responses = await Promise.all(questions.map(ask));
    const u1 = responses.length === 3 && responses.every(response =>
      response.reason === undefined && (response.pack_hits?.length ?? 0) > 0);
    if (!u1) return failure('U1 expected three ticket-sale knowledge questions to return pack cards', {
      questions,
      responses: responses.map(response => ({ reason: response.reason, total: response.total, hits: response.pack_hits?.map(hit => hit.title) ?? [] })),
    });

    ctx.recorder.event('architecture-pack.cards', {
      question: '선착순 예매 좌석 중복',
      cards: [hold.title, coldCache.title],
      onlyWhen: true,
      asked: questions.length,
      packVersion: PACK_ID,
    });
    return { ok: true };
  },
}];
