// The first minute in a terminal on a Korean computer: the AI list, the empty screen and the «no AI yet» card are in Korean.
import { expect, test } from 'bun:test';
import { FIRST_RUN_PROVIDER_SETUP_MENU_CHOICES, FIRST_RUN_PROVIDER_SETUP_MENU_KO, runFirstRunProviderSetup, type SetupKeysIO } from '../cli/setup-keys.js';
import { nextFirstScreenLines } from '../tui/branches/first-screen.js';
import { nextTuiErrorCard } from '../tui/chat/error-card.js';

async function menu(env: NodeJS.ProcessEnv): Promise<string[]> {
  const said: string[] = [];
  const io = { print: (line: string) => { said.push(line); }, ask: async (question: string) => { said.push(question); return ''; } } as unknown as SetupKeysIO;
  expect(await runFirstRunProviderSetup(io, { env } as never)).toBeNull();
  return said;
}

test('the AI list is Korean, one a line, and Enter still puts it off', async () => {
  const said = await menu({ LANG: 'ko_KR.UTF-8' });
  expect(said).toEqual([FIRST_RUN_PROVIDER_SETUP_MENU_KO.heading, FIRST_RUN_PROVIDER_SETUP_MENU_KO.choices, FIRST_RUN_PROVIDER_SETUP_MENU_KO.prompt]);
  expect(said[1]!.split('\n')).toHaveLength(8);
});

test('the Korean list names the same seven choices in the same order as the English one', async () => {
  const names = ['ChatGPT', 'Claude', 'Gemini', 'Grok', 'GLM', 'OpenRouter'];
  const korean = FIRST_RUN_PROVIDER_SETUP_MENU_KO.choices.split('\n'), english = FIRST_RUN_PROVIDER_SETUP_MENU_CHOICES.split(' · ');
  names.forEach((name, i) => { expect(korean[i]).toContain(name); expect(korean[i]).toContain(` ${i + 1} `); expect(english[i]).toContain(name); });
  expect((await menu({ LANG: 'en_US.UTF-8' }))[1]).toBe(FIRST_RUN_PROVIDER_SETUP_MENU_CHOICES);
});

test('the empty screen and the «no AI yet» card follow the language, English when not said', () => {
  const screen = { width: 100, availableRows: 10, hasMessages: false, hasActivity: false, hasNotices: false, hasDraft: false, busy: false };
  expect(nextFirstScreenLines({ ...screen, locale: 'ko' }).join('\n')).toContain('무엇이든 자연어로');
  expect(nextFirstScreenLines(screen).join('\n')).not.toMatch(/[가-힣]/u);
  expect(nextTuiErrorCard('x', 'llm-unset', 'ko').join('\n')).toContain('elanous onboarding sign-in');
  expect(nextTuiErrorCard('x', 'llm-unset').join('\n')).not.toMatch(/[가-힣]/u);
});
