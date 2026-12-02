import { describe, expect, test } from 'bun:test';
import {
  buildDelegateAgentTool,
  resolveHandEditExecutionMode,
} from './delegate-agent.js';
import {
  renderHandDirectEditAuthorityGuidance,
  renderLocalInstructionsTemplate,
} from '../../dashboard/seat-local-instructions.js';

describe('HAND-DIRECT-EDIT-WHEN-DELEGATION-UNAVAILABLE (delegation × direct-edit authority matrix)', () => {
  test('switches to direct isolated-worktree edit ONLY when direct-edit is authorized and delegation is unavailable', () => {
    const decision = resolveHandEditExecutionMode({
      directEditAuthorized: true,
      delegationAvailable: false,
      isolatedWorktree: true,
    });
    expect(decision.mode).toBe('direct-edit');
    expect(decision.directEditAllowed).toBe(true);
    expect(decision.preserveGates).toBe(true);
    expect(decision.spawnTa).toBe(false);

    const tool = buildDelegateAgentTool({
      handEditPolicy: { directEditAuthorized: true, delegationAvailable: false, isolatedWorktree: true },
    });
    expect(tool.description).toContain('자기 격리 worktree에서 직접 Edit/Write/Bash로 구현');
    expect(tool.description).toContain('TA 신규 발사 0');

    const guidance = renderHandDirectEditAuthorityGuidance({
      directEditAuthorized: true,
      delegationAvailable: false,
    });
    expect(guidance).toContain('직접 편집 폴백');
    expect(guidance).toContain('TA 신규 발사 0');

    const template = renderLocalInstructionsTemplate({
      seat: 'HAND-1',
      readmeHead: 'Implementation hand',
      principle: null,
      at: '2026-12-02T00:00:00Z',
      directEditPolicy: { directEditAuthorized: true, delegationAvailable: false },
    });
    expect(template).toContain('직접 편집 폴백');
  });

  test('keeps delegation mode when delegation paths are available even for direct-edit-authorized hands', () => {
    const decision = resolveHandEditExecutionMode({
      directEditAuthorized: true,
      delegationAvailable: true,
    });
    expect(decision.mode).toBe('delegate');
    expect(decision.directEditAllowed).toBe(false);

    const tool = buildDelegateAgentTool({
      handEditPolicy: { directEditAuthorized: true, delegationAvailable: true },
    });
    expect(tool.description).not.toContain('자기 격리 worktree에서 직접 Edit/Write/Bash로 구현');
    expect(renderHandDirectEditAuthorityGuidance({ directEditAuthorized: true, delegationAvailable: true })).toBeNull();
  });

  test('refuses direct edit on seats without direct-edit authority whether delegation is available or unavailable', () => {
    const unavailableForbidden = resolveHandEditExecutionMode({
      directEditAuthorized: false,
      delegationAvailable: false,
    });
    expect(unavailableForbidden.mode).toBe('blocked');
    expect(unavailableForbidden.directEditAllowed).toBe(false);
    expect(unavailableForbidden.preserveGates).toBe(true);
    expect(unavailableForbidden.spawnTa).toBe(false);

    const availableForbidden = resolveHandEditExecutionMode({
      directEditAuthorized: false,
      delegationAvailable: true,
    });
    expect(availableForbidden.mode).toBe('delegate');
    expect(availableForbidden.directEditAllowed).toBe(false);

    const tool = buildDelegateAgentTool({
      handEditPolicy: { directEditAuthorized: false, delegationAvailable: false },
    });
    expect(tool.description).not.toContain('자기 격리 worktree에서 직접 Edit/Write/Bash로 구현');

    expect(renderHandDirectEditAuthorityGuidance({ directEditAuthorized: false, delegationAvailable: false })).toBeNull();
    const template = renderLocalInstructionsTemplate({
      seat: 'OP',
      readmeHead: 'Operations seat (no direct edit)',
      principle: null,
      at: '2026-12-02T00:00:00Z',
      directEditPolicy: { directEditAuthorized: false, delegationAvailable: false },
    });
    expect(template).not.toContain('직접 편집 폴백');
  });
});
