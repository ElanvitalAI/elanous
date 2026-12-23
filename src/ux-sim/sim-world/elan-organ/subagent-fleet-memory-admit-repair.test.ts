import { test } from 'bun:test';
import { alternativeBody, fallingFree } from './subagent-fleet-memory-admit-repair.js';

test('alternative body obeys host admission', alternativeBody);
test('resident RSS is not charged twice at launch and tick', fallingFree);
