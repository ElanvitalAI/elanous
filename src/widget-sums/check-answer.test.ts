import { expect, test } from 'bun:test';
import { checkAnswer, mayHoldWidget, repairedBody, unsureLine, writtenSoFar } from './check-answer.js';

const read = (text: string) => checkAnswer(text, { ended: true });
const states = (text: string): string[] => read(text).widgets.map((one) => one.state);
const csv = (...rows: string[]): string => `\`\`\`csv\n${rows.join('\n')}\n\`\`\``;

test('a bill: the wrong line, and every sum that stood on it, is put right, in the words too', () => {
  const said = `총액은 **45,000원**입니다.\n\n${csv('품목,수량,단가,금액', '사과,10,1200,12000', '배,5,3000,15500', '귤,20,500,10000', '소계,,,38000', '부가세 10%,,,3800', '합계,,,45000')}\n`;
  const { text, widgets } = read(said);
  expect(widgets[0]).toMatchObject({ kind: 'csv', state: 'repaired', wrong: 4 });
  expect(text).toBe(`총액은 **40,700원**입니다.\n\n${csv('품목,수량,단가,금액', '사과,10,1200,12000', '배,5,3000,15000', '귤,20,500,10000', '소계,,,37000', '부가세 10%,,,3700', '합계,,,40700')}\n`);
});

test('a markdown table keeps its units, commas and bold', () => {
  const { text } = read('| 항목 | 1월 | 2월 | 합계 |\n|---|---:|---:|---:|\n| 가 | 1,000원 | 2,000원 | 3,000원 |\n| 나 | 500원 | 700원 | 1,300원 |\n| **합계** | **1,500원** | **2,600원** | **4,200원** |\n');
  expect(text).toContain('| 나 | 500원 | 700원 | 1,200원 |');
  expect(text).toContain('| **합계** | **1,500원** | **2,700원** | **4,200원** |');
});

test('shares, growth and averages', () => {
  expect(read(csv('부서,인원,비중', '가,10,20%', '나,15,30%', '다,25,55%', '합계,50,100%')).text).toContain('다,25,50%');
  expect(read(csv('제품,작년,올해,증감률(%)', 'A,100,120,20', 'B,200,190,-5', 'C,50,80,65')).text).toContain('C,50,80,60');
  expect(read(csv('연도,매출,성장률', '2023,100,', '2024,110,10', '2025,132,25')).text).toContain('2025,132,20');
  expect(read(csv('이름,국어,수학,평균', '가,80,90,85', '나,70,75,72.5', '다,100,90,94')).text).toContain('다,100,90,95');
});

test('right tables stay as they were written, also the ones that only look wrong', () => {
  for (const text of [
    csv('항목,금액', '항공권,1550000', '숙소,644400', '할인 전 합계,2194400', '10% 할인,-219440', '최종 금액,1974960'),
    csv('항목,수량,단위,단가(원),금액(원)', '철거,47,㎡,38500,1809500', '바닥,83,㎡,64700,5370100', '소계,0,0,0,7179600', '일반관리비(6%),0,0,0,430776', '부가세(10%),0,0,0,761038', '총액,0,0,0,8371414'),
    csv('품목,수량,단가,매출,카드수수료(1.5%),순매출', '식빵,64,4300,275200,4128,271072', '크루아상,87,3900,339300,5090,334210', '바게트,38,4700,178600,2679,175921', '케이크,9,34500,310500,4658,305842', '쿠키,156,1800,280800,4212,276588', '합계,354,0,1384400,20766,1363634'),
    csv('월,사용량,단가_원_kWh,요금', '1월,412,187,77044', '2월,387,187,72369', '합계,799,187,149413'),
    csv('이름,국어,수학,총점,평균', '민수,87,93,180,90', '지영,94,88,182,91', '평균,90.5,90.5,181,90.5'),
    csv('국가,인구(만명),순위', '인도,143000,1', '중국,141000,2', '미국,34000,3'),
    csv('회차,상환액,남은 원금', '1회,100,900', '2회,100,800', '합계,200,0'),
    csv('항목,비중(%)', '가,33.3', '나,33.3', '다,33.3', '합계,100'),
  ]) { expect(states(text)).toEqual(['right']); expect(read(text).text).toBe(text); }
});

test('parts that are not clear: one plain line, and the second answer of the model when it is the same block', () => {
  const block = csv('품목,가격', '커피,4500', '빵,미정', '차,3000', '합계,9000');
  const { text, widgets } = read(`여기 있어요.\n\n${block}\n끝.`);
  expect(widgets[0]).toMatchObject({ state: 'unsure' });
  expect(text).toBe(`여기 있어요.\n\n${block}\n\n${unsureLine('가')}\n\n끝.`);
  const again = repairedBody('csv', `Here:\n${csv('품목,가격', '커피,4500', '빵,1500', '차,3000', '합계,9000')}`)!;
  expect(checkAnswer(`${block}\n`, { ended: true, answers: new Map([[block, again]]) }).text).toBe(`${csv('품목,가격', '커피,4500', '빵,1500', '차,3000', '합계,9000')}\n`);
  // The names, their order and the units are the person's: a second answer that changes them is no repair.
  for (const [from, to] of [['커피,4500\n빵,1500', '빵,1500\n커피,4500'], ['차,3000', '홍차,3000'], ['커피,4500', '커피,4500원']] as const) {
    const changed = repairedBody('csv', csv('품목,가격', '커피,4500', '빵,1500', '차,3000', '합계,9000').replace(from, to))!;
    expect(checkAnswer(block, { ended: true, answers: new Map([[block, changed]]) }).widgets[0]!.state).toBe('unsure');
  }
  // Another table is no repair.
  const other = repairedBody('csv', csv('품목,가격', '커피,4500', '차,3000', '합계,7500'))!;
  expect(checkAnswer(block, { ended: true, answers: new Map([[block, other]]) }).widgets[0]!.state).toBe('unsure');
});

test('charts and calculators', () => {
  expect(read('```chart\ntitle: 비용\nx: [가, 나, 합계]\nvalues: [10, 20, 35]\nunit: 만원\n```').text).toContain('values: [10, 20, 30]');
  const live = (block: unknown): string => `\`\`\`live\n${JSON.stringify(block)}\n\`\`\``;
  const input = JSON.parse('{"id":"price","label":"가격","min":1,"max":9,"value":3}') as unknown;
  expect(states(live({ inputs: [input], results: [{ label: '합', formula: 'price*2' }] }))).toEqual(['right']);
  expect(states(live({ inputs: [input], results: [{ label: '합', formula: 'price*2' }, { label: '차', formula: 'cost*2' }] }))).toEqual(['unsure']);
  expect(states(live({ results: [{ label: '합계', value: 90, unit: '원' }], bars: [{ label: '가', value: 30 }, { label: '나', value: 50 }], barsUnit: '원' }))).toEqual(['unsure']);
});

test('nothing of an answer is run, and an answer without a block is given back untouched', () => {
  const trap = '```live\n{"results":[{"label":"x","formula":"constructor.constructor(\\"globalThis.hit=1\\")()"}]}\n```';
  expect(states(trap)).toEqual(['unsure']);
  expect((globalThis as { hit?: number }).hit).toBeUndefined();
  const words = 'Ahoy | matey — 3 + 4 = 8.\n\n```ts\nconst total = 1;\n```';
  expect(mayHoldWidget(words)).toBe(false);
  expect(read(words).text).toBe(words);
});

test('while a table is written its total waits for the end', () => {
  const head = '```csv\n품목,금액\n사과,100\n배,200\n';
  expect(writtenSoFar(`${head}귤,3`)).toBe(head);
  expect(writtenSoFar(`${head}합계,900\n`)).toBe(head);
  expect(writtenSoFar(`${head}합계,900\n\`\`\``)).toBe(`${head}합계,900\n\`\`\``);
  expect(writtenSoFar('| a | b |\n|---|---|\n| x | 1 |\n| Total | 4 |\n')).toBe('| a | b |\n|---|---|\n| x | 1 |\n');
});
