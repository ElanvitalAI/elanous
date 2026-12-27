// CHAT-HOW-FULL — parent cell proof reuses the shipped U1 context-room contract.
import { runContextRoomUsageScenario } from './chat-how-full-rest-u1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-HOW-FULL',
  title: 'Context panel shows room usage and what consumes it',
  run: runContextRoomUsageScenario,
}];
