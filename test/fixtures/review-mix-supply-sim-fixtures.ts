import { adaptiveReviewMix, reviewSupplyFrom, type AdaptiveConfig, type PaceFact } from '../../src/kit/review-mix/supply.js';

export const NOW = Date.UTC(2026, 11, 16, 17, 0);
export const H = 3_600_000;
export const config: AdaptiveConfig = { floorPercent: 5, ceilingPercent: 60, minHours: 1, unknownResetHours: 168, // 출처: #47055 review.yaml adaptive / scene value
  supply: { terra: { pace: 'openai-codex' }, 'claude-acp': { pool: 'claude' }, 'gemini-acp': { pace: 'agy:Gemini Models' }, grok: { pace: 'grok', capPercent: 70 } } }; // 출처: #47055 review.yaml adaptive / scene value
export const base = { terra: 25, 'claude-acp': 25, 'gemini-acp': 25, grok: 25 };
export const pace = (id: string, used: number, cap: number, hours: number): PaceFact => ({ id, usedPercent: used, capPercent: cap, endMs: NOW + hours * H });
export const claude = (account: string, used: number, hours: number, verdict = 'ok') => ({ account, verdict, sevenDay: { used, resetsAt: NOW + hours * H } });
export const split = (rows: PaceFact[], pool: ReturnType<typeof claude>[], blocked = {}) => adaptiveReviewMix({ base, policy: config, now: NOW,
  supply: reviewSupplyFrom({ config, reviewers: ['terra', 'claude-acp', 'gemini-acp', 'grok'], paceRows: rows, claude: { pool, stopAt: 0.8 }, blocked, now: NOW }) });
export const sum = (m: Record<string, number | undefined>) => Object.values(m).reduce<number>((a, b) => a + (b ?? 0), 0);
export const rich = [pace('openai-codex:default', 20, 100, 120), pace('openai-codex:team', 20, 100, 120), pace('agy:Gemini Models', 5, 95, 80), pace('grok:default', 20, 80, 40)];
