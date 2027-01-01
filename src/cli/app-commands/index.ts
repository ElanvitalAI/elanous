import type { Command } from 'commander';
import { registerOpen } from './open.js';
import { registerList } from './ls.js';
import { registerAdd } from './add.js';

export function registerMemberAppCommands(app: Command): void {
  registerList(app);
  registerAdd(app);
  registerOpen(app);
}
