export type GraphMemoryScope = 'instance' | 'template' | 'global';
export type GraphMemoryAction = 'read' | 'write' | 'promote';
export interface GraphMemoryDeclaration {
  readonly action: GraphMemoryAction;
  readonly read?: readonly GraphMemoryScope[];
  readonly write?: GraphMemoryScope;
  readonly promote?: { readonly to: 'template' | 'global'; readonly validationNode: string; readonly approvalNode?: string };
}

const SCOPES = ['instance', 'template', 'global'] as const;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function parseGraphMemoryDeclaration(value: unknown): GraphMemoryDeclaration {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('memory declaration must be an object');
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).some(key => !['action', 'read', 'write', 'promote'].includes(key)) ||
    !['read', 'write', 'promote'].includes(String(raw.action))) throw new Error('invalid memory action');
  const action = raw.action as GraphMemoryAction;
  const read = raw.read;
  if (read !== undefined && (!Array.isArray(read) || read.length === 0 ||
    read.some(scope => !SCOPES.includes(scope)) || new Set(read).size !== read.length)) throw new Error('invalid memory.read scopes');
  if (raw.write !== undefined && !SCOPES.includes(raw.write as GraphMemoryScope)) throw new Error('invalid memory.write scope');
  const promote = raw.promote;
  if (promote !== undefined && (!promote || typeof promote !== 'object' || Array.isArray(promote) ||
    Object.keys(promote).some(key => !['to', 'validationNode', 'approvalNode'].includes(key)) ||
    !['template', 'global'].includes(String((promote as Record<string, unknown>).to)) ||
    typeof (promote as Record<string, unknown>).validationNode !== 'string' ||
    !ID.test((promote as { validationNode: string }).validationNode) ||
    ((promote as Record<string, unknown>).approvalNode !== undefined &&
      (typeof (promote as Record<string, unknown>).approvalNode !== 'string' ||
        !ID.test((promote as { approvalNode: string }).approvalNode))))) throw new Error('invalid memory.promote declaration');
  if (action === 'read' && (!read || raw.write !== undefined || promote !== undefined)) throw new Error('memory.read needs read scopes only');
  if (action === 'write' && (read !== undefined || promote !== undefined || (raw.write !== undefined && raw.write !== 'instance')))
    throw new Error('memory.write starts in instance; template/global require promotion');
  if (action === 'promote' && (!promote || read !== undefined || raw.write !== undefined ||
    ((promote as { to: string }).to === 'global' && !(promote as { approvalNode?: string }).approvalNode)))
    throw new Error('memory.promote needs validation and global approval');
  return { action, ...(read ? { read: read as GraphMemoryScope[] } : {}),
    ...(raw.write ? { write: raw.write as GraphMemoryScope } : {}),
    ...(promote ? { promote: promote as GraphMemoryDeclaration['promote'] } : {}) };
}
