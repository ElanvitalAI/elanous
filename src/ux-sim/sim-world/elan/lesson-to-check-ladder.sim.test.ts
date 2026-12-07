import { test } from 'bun:test';
import { replayLessonPromotion } from './lesson-to-check-ladder.js';

test('ELAN-LESSON-TO-CHECK-LADDER routes recurring lessons before writing to the pack', () => {
  replayLessonPromotion(() => {});
});
