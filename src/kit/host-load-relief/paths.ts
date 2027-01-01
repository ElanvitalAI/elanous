import { join } from 'node:path';

export const RELIEF_POLICY_FILE = 'host-load-relief.yaml';
export const reliefPolicyPath = (): string => (require('./live.js') as typeof import('./live.js')).reliefPolicyPath();
export const reliefHome = (stateRoot: string): string => join(stateRoot, 'loop-agents', 'guardian');
