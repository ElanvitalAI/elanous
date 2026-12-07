import { join } from 'node:path';

export const deskRoot = (stateRoot: string): string => join(stateRoot, 'gate-desk');
