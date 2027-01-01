import { expect, test } from 'bun:test';
import { toolSurface } from '../boot/daemon-tools/index.js';
import { START_TOOLS } from './coding-agent-ask.js';
import { OPEN_ASKED, OPEN_TOLD } from './open-tool-ask.js';
import { requiresAcpToolApproval } from './tool-approval.js';
import { NOT_ASKED } from './tool-reach.js';

test('every tool of the widest surface is asked about, or says why not', () => {
  const names = toolSurface('webterm').specs.map((spec) => spec.name).filter((name) => !name.includes('__') && !/^(desktop|companion)_browser_/.test(name));
  expect(names).toContain('SpawnCodingAgentHeadless'); // the surface was really built
  expect(names.filter((name) => !requiresAcpToolApproval(name) && !(name in NOT_ASKED))).toEqual([]);
  // Each tool that starts a coding AI says so in the list.
  for (const name of START_TOOLS) expect(NOT_ASKED[name]).toStartWith('asked in the chat');
  for (const name of OPEN_ASKED) expect(NOT_ASKED[name]).toStartWith('asked in the owner chat');
  for (const name of OPEN_TOLD) expect(NOT_ASKED[name]).toContain('told in one line');
});
