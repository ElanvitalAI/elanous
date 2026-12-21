import { test } from 'bun:test';
import { tmpdir } from 'node:os';
import { proveRetirement } from './GOAL-REIMPL-ZOMBIE-VM-TTL-PROOF.js';

test('supervisors/GOAL-REIMPL-ZOMBIE-VM-TTL-PROOF', () => proveRetirement(tmpdir()));
