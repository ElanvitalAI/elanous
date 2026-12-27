// ELAN-ASK-RUN-47D18494-970B-45D5-9D12-0C2F877891E0-1 — Desktop sim device renders terminal screen in Korean and English
// Proves: the desktop sim world renders the terminal screen, panel strip, and browser bar in both Korean and English modes
// and reports any listed English words found in Korean mode.
import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import {
  LISTED_ENGLISH_WORDS,
  findListedEnglishWords,
  renderWorkScreenWords,
  reportListedEnglishInKorean,
} from './work-screen-speaks-korean.js';

const EXPECTED_ENGLISH = {
  terminalScreen: ['Chat', 'Terminal', 'New terminal', 'New chat', 'Search chats', 'No chats yet', 'Browser', 'Files'],
  panelStrip: ['Browser', 'Files', 'Work', 'Split', 'My turn'],
  browserBar: ['Search or enter address', 'Take over', 'Let the agent take over', 'Save', 'Allow', 'Block'],
} as const;

const EXPECTED_KOREAN = {
  terminalScreen: ['대화', '터미널', '새 터미널', '새 대화', '대화 검색', '아직 대화가 없습니다', '브라우저', '파일'],
  panelStrip: ['브라우저', '파일', '작업', '나누기', '내 차례'],
  browserBar: ['저장', '나중에', 'AI 에게 맡기기', '직접 하기'],
} as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WORK-SCREEN-KOREAN-SIM-HARNESS',
    title: 'Desktop sim device renders terminal screen in Korean and English',
    async run(ctx) {
      const ko = await renderWorkScreenWords('ko-KR');
      const en = await renderWorkScreenWords('en-US');

      for (const word of EXPECTED_ENGLISH.terminalScreen) {
        assert.ok(en.terminalScreen.some((w) => w === word || w.includes(word)), `English terminalScreen missing «${word}»`);
      }
      for (const word of EXPECTED_ENGLISH.panelStrip) {
        assert.ok(en.panelStrip.some((w) => w === word || w.includes(word)), `English panelStrip missing «${word}»`);
      }
      for (const word of EXPECTED_ENGLISH.browserBar) {
        assert.ok(en.browserBar.some((w) => w === word || w.includes(word)), `English browserBar missing «${word}»`);
      }

      for (const word of EXPECTED_KOREAN.terminalScreen) {
        assert.ok(ko.terminalScreen.some((w) => w === word || w.includes(word)), `Korean terminalScreen missing «${word}»`);
      }
      for (const word of EXPECTED_KOREAN.panelStrip) {
        assert.ok(ko.panelStrip.some((w) => w === word || w.includes(word)), `Korean panelStrip missing «${word}»`);
      }
      for (const word of EXPECTED_KOREAN.browserBar) {
        assert.ok(ko.browserBar.some((w) => w === word || w.includes(word)), `Korean browserBar missing «${word}»`);
      }

      const report = reportListedEnglishInKorean(ko);
      assert.ok(Array.isArray(report.terminalScreen) && Array.isArray(report.panelStrip) && Array.isArray(report.browserBar));

      // Verify the detector itself reports listed English words and passes when none are present.
      assert.deepEqual(findListedEnglishWords(['대화', '터미널'], LISTED_ENGLISH_WORDS.terminalScreen), []);
      assert.deepEqual(
        findListedEnglishWords(['대화', 'Search chats', 'Terminal'], LISTED_ENGLISH_WORDS.terminalScreen),
        ['Terminal', 'Search chats'],
      );

      ctx.recorder.event('work-screen-korean-sim-harness', {
        koCounts: { terminalScreen: ko.terminalScreen.length, panelStrip: ko.panelStrip.length, browserBar: ko.browserBar.length },
        enCounts: { terminalScreen: en.terminalScreen.length, panelStrip: en.panelStrip.length, browserBar: en.browserBar.length },
        englishInKorean: report,
      });
      return { ok: true };
    },
  },
];
