import { expect, test } from 'bun:test';
import { mandateFailures } from './ceo-mandate.js';
import { chainFailures } from './federation-chain.js';
import { disasterFailures } from './guardian-disasters.js';
import { revivalFailures } from './chaos-kong-revival.js';

test('op/ceo-mandate: six powers each act through a door or file a missing organ', () => { expect(mandateFailures()).toEqual([]); });
test('op/federation-chain: the night cascade recovers lands/h with one order per tick to the front-most owner', () => { expect(chainFailures()).toEqual([]); });
test('op/guardian-disasters: D1–D7 detected, healed through the right owner and verified', () => { expect(disasterFailures()).toEqual([]); });
test('op/chaos-kong-revival: nexus → OP → guardian · COS · rest in order · partial wipeouts · unrevivable climbs to the Director', () => { expect(revivalFailures()).toEqual([]); });
