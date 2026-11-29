import { join } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';

export function defaultMsgStorePath(): string { return join(elanousStateRoot(), 'msg', 'messages.db'); }
