import { join } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';

export function defaultMsgStorePath(stateRoot = elanousStateRoot()): string { return join(stateRoot, 'msg', 'messages.db'); }
