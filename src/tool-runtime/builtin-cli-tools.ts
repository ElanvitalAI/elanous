import { resolve } from 'node:path';
import { loadCliTools } from './cli-tool-executor.js';

export const BUILTIN_CLI_TOOLS = loadCliTools(
  resolve(import.meta.dir, '../../plugins/creative-higgsfield/cli-tools.yaml'),
  resolve(import.meta.dir, '../../graphs/policies/creative-higgsfield.yaml'),
);
