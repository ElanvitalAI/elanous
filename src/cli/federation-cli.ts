import type { Command } from 'commander';
import { registerFederationExport } from './federation-export-command.js';
import { registerFederationCadence } from './federation-cadence-command.js';
import { registerFederationUp } from './federation-up-command.js';
import { registerFederationLint } from './federation-lint-command.js';

export { parseFederationUpPolicy } from './federation-command-inputs.js';
export { federationLintLive, lintElsPeers } from './federation-lint-command.js';

export function registerFederationCommands(program: Command): void {
  const fed = program.command('federation').description('federation.yaml — the one declaration of hosts · spaces · seats · loops · services: export · up · lint');
  registerFederationExport(fed);
  registerFederationCadence(fed);
  registerFederationUp(fed);
  registerFederationLint(fed);
}
