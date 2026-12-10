import { mock } from 'bun:test';
import * as fs from 'node:fs';
const originalUnlink = fs.unlinkSync;
mock.module('node:fs', () => ({ ...fs, unlinkSync(path: Parameters<typeof originalUnlink>[0]) {
  if (String(path).includes('cap-override-') && String(path).endsWith('.json')) return;
  return originalUnlink(path);
} }));
