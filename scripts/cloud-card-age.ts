#!/usr/bin/env bun
import { listCloudCardsOlderThanAgeLimit } from '../src/knowledge/cloud-card-age.js';

try {
  const cards = listCloudCardsOlderThanAgeLimit();
  console.log(cards.length ? cards.map(card => card.text).join('\n\n') : 'No cloud cards need rereading.');
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
