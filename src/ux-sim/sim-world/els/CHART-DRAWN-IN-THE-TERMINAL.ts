// CHART-DRAWN-IN-THE-TERMINAL — an answer with a ```chart block is a chart in the terminal (goal of 0.4.29).
// Real paths: the log view of saved and arriving answers · the YAML screen host · a session turn (the assistant is told).
// Red without the change: the block is dim text, `chart` is no primitive and the turn's prompt says nothing about it.
import chalk from 'chalk';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify, parse } from 'yaml';
import { createUiScreenHost } from '../../../els/ui-screen-host.js';
import type { LLMMessage } from '../../../llm.js';
import { runTurn } from '../../../session/chat.js';
import { createSession, type SerializedMessage } from '../../../session/index.js';
import { logViewLines, streamReplyLines } from '../../../tui/chat/log-view.js';
import { CHART_BLOCK_GUIDE } from '../../../ui/chart-spec.js';
import { testFakeLlmProvider, withFakeModelScene, type FakeModelScene } from '../../fake-llm.js';
import type { SimWorldScenario } from '../types.js';

const pack = parse(readFileSync(new URL('../../worlds/packs/els/CHART-DRAWN-IN-THE-TERMINAL.yaml', import.meta.url), 'utf8')) as {
  scenarios: { id: string }[];
  fixture: { description: string; rows80: string[] };
};

const plain = (row: string): string => row.replace(/\u001b\[[0-9;]*m/g, '').replace(/\u001b\]8;[^\u0007\u001b]*(\u0007|\u001b\\)/g, '');
const answer = (content: string): SerializedMessage => ({ role: 'assistant', content, ts: '2026-12-26T06:00:00.000Z' });
const fenced = (source: string, language = 'chart'): string => `\`\`\`${language}\n${source.replace(/\n$/, '')}\n\`\`\``;
/** The rows of a saved answer as the log shows them, without colour and without the blank row after it. */
const shown = (message: SerializedMessage, columns: number): string[] => logViewLines([message], columns).map(plain).slice(0, -1);
const draw = (description: string | Record<string, unknown>, columns = 80): string[] =>
  shown(answer(fenced(typeof description === 'string' ? description : stringify(description))), columns);
const tooWide = (rows: readonly string[], columns: number): string[] => rows.filter(row => Bun.stringWidth(row) > columns);
const widest = (rows: readonly string[]): number => Math.max(...rows.map(row => Bun.stringWidth(row)));

function screenRows(w: number, h: number): string[] {
  const fixture = parse(pack.fixture.description) as { values: number[] } & Record<string, unknown>;
  const { values, ...config } = fixture;
  const host = createUiScreenHost({
    source: () => ({
      screenYaml: 'screen: chart-scene@1\nuses: [chart-card@1]\nlayout: { cols: [1], rows: [1] }\nareas:\n  - { at: [0, 0], use: chart-card, props: { landed: "run:chart-scene/landed" } }\n',
      componentYamls: {
        'chart-card': stringify({
          component: 'chart-card@1', props: { landed: { type: 'string' } },
          body: [{ chart: { bind: '{landed}', ...config } }],
        }),
      },
    }),
    values: () => ({ 'run:chart-scene/landed': values }),
    verbs: new Map(),
    run: () => {},
  });
  return host.render({ w, h }, false);
}

/** One turn of a session of this source under the simulation's own brain; returns the request that brain was sent. */
async function turnRequest(root: string, source: 'tui' | 'telegram'): Promise<LLMMessage[]> {
  const scene: FakeModelScene = { ordinaryTool: 'Read', steps: [{ type: 'text', delta: 'ok' }], requests: [] };
  const previous = process.env.ELANOUS_SESSION_ROOT;
  process.env.ELANOUS_SESSION_ROOT = join(root, `sessions-${source}`);
  try {
    const session = createSession({ provider: testFakeLlmProvider.name, model: testFakeLlmProvider.defaultModel, source });
    await withFakeModelScene(scene, () => runTurn({
      userConfig: { chat: {}, llm: { provider: 'fake', model: 'fake', memoryJudge: { enabled: false, crossRecall: false } } } as never,
      sessionId: session.id, userText: 'how many landed', systemPrompt: 'base', skipMemoryInjection: true,
      disableSimpleQuestionFastRoute: true, provider: testFakeLlmProvider,
      tools: [{ name: 'Read', description: 'read', parameters: { type: 'object', properties: {} } }],
      dispatchTool: async () => 'ok',
    }));
    return scene.requests[0]?.messages ?? [];
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_SESSION_ROOT;
    else process.env.ELANOUS_SESSION_ROOT = previous;
  }
}

export const chartInTerminalScenario: SimWorldScenario = {
  id: pack.scenarios[0]!.id,
  title: 'A chart block in an answer is drawn as a chart in the terminal',
  async run({ universeRoot, recorder }) {
    const failed: string[] = [];
    const check = (name: string, pass: boolean, seen?: unknown): void => {
      if (!pass) failed.push(seen === undefined ? name : `${name}: ${JSON.stringify(seen).slice(0, 2000)}`);
      recorder.event('check', { name, pass, ...(pass || seen === undefined ? {} : { seen }) });
    };
    const block = fenced(pack.fixture.description);
    const expected = pack.fixture.rows80;

    // 1 — the saved answer at 80.
    const message = answer(block);
    const at40 = shown(message, 40);
    const at80 = shown(message, 80);
    const at160 = shown(message, 160);
    recorder.event('drawing', { at40, at80, at160 });
    check('width 80 is the expected drawing', JSON.stringify(at80) === JSON.stringify(expected), at80);

    // 2 — the same description as a YAML screen's chart node with a bound list.
    const screen = screenRows(80, expected.length);
    check('screen rows are exactly h × w', screen.length === expected.length && screen.every(row => Bun.stringWidth(row) === 80), screen);
    check('screen draws the same rows', JSON.stringify(screen.map(row => row.trimEnd())) === JSON.stringify(expected), screen);

    // 3 — the terminal's assistant is told once, in the leading prompt; another surface is not.
    const told = await turnRequest(universeRoot, 'tui');
    const lead = typeof told[0]?.content === 'string' ? told[0].content : '';
    check('terminal turn carries the guide in its leading prompt', told[0]?.role === 'system' && told[0].cacheVolatile !== true
      && lead.startsWith('base') && lead.split(CHART_BLOCK_GUIDE).length === 2, told);
    const other = await turnRequest(universeRoot, 'telegram');
    check('another source is not told', other.length > 0 && !JSON.stringify(other).includes('```chart'), other);

    // Widths and a change of width (the same saved message, 40 first).
    for (const [w, rows] of [[40, at40], [80, at80], [160, at160]] as const) check(`no row wider than ${w}`, tooWide(rows, w).length === 0, rows);
    check('at 40 the labels are thinned', at40.at(-1)!.trim().split(/\s+/).join(' ') === '02:22 03:22 04:22 05:22', at40);
    check('at 40 rows 1 and 2 drop from the right', at40[0]!.endsWith('· landed') && at40[1]!.endsWith('min 6'), at40);
    check('at 160 every label, widest 155', at160.at(-1)!.trim().split(/\s+/).length === 8 && widest(at160) === 155, at160);

    // A block still arriving.
    const arriving = streamReplyLines(`Landed so far:\n\n${block.slice(0, block.indexOf('values:'))}`, 80).map(plain);
    check('an unfinished block shows one line and no YAML', arriving.filter(row => row === 'drawing chart…').length === 1
      && !arriving.join('\n').includes('title:') && !arriving.join('\n').includes('2026-12-26T'), arriving);
    check('the finished block arriving is the chart', JSON.stringify(streamReplyLines(block, 80).map(plain)) === JSON.stringify(expected), arriving);

    // Values at the edges.
    const empty = draw('title: none\nvalues: []');
    check('empty says no data', empty.join('|') === 'none|no data', empty);
    check('only gaps says no data', draw('values: [null, null]').at(-1) === 'no data');
    // The answer a real assistant gave on 12-26: the unit is three words.
    const words = draw({ title: 'Landings per hour today', x: ['09h', '10h', '11h', '12h', '13h'], series: [{ name: 'Landings', values: [12, 18, 31, 27, 40] }, { name: 'Target', values: [30, 30, 30, 30, 30] }], unit: 'landings per hour' });
    check('a unit of three words is drawn', words[0]!.includes('(landings per hour)') && words.some(row => row.includes('█')) && !words.join('|').includes('chart:'), words);
    const cutUnit = draw({ title: 'Landings', values: [12, 18], unit: 'landings per hour of this build server' });
    check('a longer unit is cut and the chart is drawn', cutUnit[0]!.includes('(landings per hour of th…)') && cutUnit.some(row => row.includes('█')), cutUnit);
    const zero = draw('values: [0, 0, 0]');
    check('all zero is the bottom rule alone', zero.some(row => row.startsWith('0 └')) && !zero.some(row => /[┤│▁-█]/.test(row)), zero);
    const equal = draw('values: [5, 5, 5]');
    check('equal values reach their tick', equal.some(row => row.startsWith('6 ┤')) && equal.filter(row => row.includes('███')).length > 0, equal);
    const negative = draw('values: [30, -10, 20]');
    const zeroAt = negative.findIndex(row => /^\s*0 ┤/.test(row));
    const floorAt = negative.findIndex(row => row.includes('-10 └'));
    check('negative bars hang under the 0 row', zeroAt >= 0 && floorAt > zeroAt && negative.slice(zeroAt, floorAt).some(row => /[▀█]/.test(row))
      && negative[1]!.includes('min -10'), negative);
    const large = draw('values: [1000000000, 250000000]');
    check('a billion keeps its axis', large.some(row => row.trimStart().startsWith('1B ┤')) && large[1]!.includes('max 1,000,000,000') && tooWide(large, 80).length === 0, large);
    const korean = draw('title: 서버별 착지\nform: bars\nx: [본부서버이름이아주긴첫번째, 둘째, 셋째]\nvalues: [12, 7, null]', 30);
    check('Korean names in bars stay in the window', korean.some(row => row.includes('█') && row.endsWith(' 12')) && korean.at(-1)!.endsWith('—') && tooWide(korean, 30).length === 0, korean);
    const long = draw({ values: Array.from({ length: 300 }, (_, i) => i % 40) });
    check('more values than cells are a line', long.some(row => /[\u2801-\u2808\u280a-\u28ff]/.test(row)) && !long.some(row => /[▁-█]/.test(row)) && tooWide(long, 80).length === 0, long);
    check('under 24 cells only the two text rows', draw(pack.fixture.description, 20).length === 2);

    // Colour off gives the same characters.
    const level = chalk.level;
    try {
      chalk.level = 3;
      const colour = shown(answer(block), 80);
      chalk.level = 0;
      const none = logViewLines([answer(block)], 80).slice(0, -1);
      check('colour off gives the same characters', JSON.stringify(colour) === JSON.stringify(none) && !none.join('').includes('\u001b['), none);
    } finally {
      chalk.level = level;
    }

    // Wrong descriptions: one line that says what is wrong, then the text as written.
    for (const [name, source] of [
      ['wrong', 'values: seven'],
      ['unknown field', 'values: [1]\nurl: here'],
      ['alias', 'x: &a [1, 2]\nvalues: *a'],
      ['501 values', `values: [${Array.from({ length: 501 }, () => 1).join(', ')}]`],
      ['33 KB', `values: [1]\ntitle: ${'t'.repeat(33_000)}`],
    ] as const) {
      const rows = draw(source);
      const text = rows.join('').replace(/\s+/g, '');
      check(`refused: ${name}`, rows.filter(row => row.startsWith('chart: ')).length === 1 && rows[0]!.startsWith('chart: ')
        && text.includes(source.slice(0, 12).replace(/\s+/g, '')) && tooWide(rows, 80).length === 0, rows.slice(0, 4));
    }

    // Other languages are printed as before.
    for (const language of ['yaml', 'mermaid']) {
      const rows = shown(answer(fenced('values: [1, 2]', language)), 80);
      check(`${language} block is untouched`, JSON.stringify(rows) === JSON.stringify(['    values: [1, 2]']), rows);
    }

    recorder.event('done-when', { pass: failed.length === 0, failed: failed.length });
    return failed.length === 0 ? { ok: true } : { ok: false, diff: failed.join('\n') };
  },
};

export const simWorldScenarios = [chartInTerminalScenario] as const;
