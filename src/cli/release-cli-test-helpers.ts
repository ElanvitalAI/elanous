import { registerReleaseCommands as registerReleaseCommandsImpl } from './release-cli.js';

export const registerReleaseCommands: typeof registerReleaseCommandsImpl = (...args) => {
  const [program, releaseRunDeps = {}, landedDeps = {}, hqDeps = {}, lightRcDeps = {}, rehearsalDeps = {}, resumeDeps = {}, checklistEvidenceReader] = args;
  registerReleaseCommandsImpl(program, { assertCliCurrent: () => {}, ...releaseRunDeps }, landedDeps, hqDeps,
    lightRcDeps, rehearsalDeps, resumeDeps, checklistEvidenceReader, { listOpenPullRequests: () => [] });
};
