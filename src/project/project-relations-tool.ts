import type { DaemonToolSurface } from '../boot/daemon-tools/types.js';
import { DESIGN_DOCUMENT_SPEC, readDesignDocument } from '../design/docs/doc-tool.js';
import { getProject } from './project-store.js';
import { getProjectContextReceptor } from './project-context.js';
import { getProjectKnowledge } from './project-knowledge.js';
import { maxRelationDepth } from './project-relations.js';
import { dispatchProjectRead, PROJECT_READ_NAME, PROJECT_READ_SPEC } from './project-read-tool.js';

export const PROJECT_RELATIONS_NAME = 'project_relations';

export function withProjectRelations<T extends DaemonToolSurface | undefined>(surface: T, projectId?: string): T | DaemonToolSurface {
  if (!surface || surface.kind === 'none' || !projectId) return surface;
  return {
    kind: surface.kind,
    get specs() {
      // PROJECT-CHAT-READ — project_read first: the read tool a project question reaches for at step one.
      return [...surface.specs, { ...PROJECT_READ_SPEC, parameters: { ...PROJECT_READ_SPEC.parameters } }, DESIGN_DOCUMENT_SPEC, {
        name: PROJECT_RELATIONS_NAME,
        description: 'Trace project task or milestone dependencies and cite the source rows. Use downstream for delay impact.',
        parameters: {
          type: 'object', additionalProperties: false, required: ['from', 'direction', 'depth'],
          properties: {
            project: { type: 'string', description: 'Defaults to the chat project.' },
            from: { type: 'string', description: 'Starting task or milestone ID.' },
            direction: { enum: ['downstream', 'upstream'], type: 'string' },
            depth: { type: 'integer', minimum: 1, maximum: maxRelationDepth() },
          },
        },
      }];
    },
    async dispatch(name, args, ctx) {
      if (name === DESIGN_DOCUMENT_SPEC.name) {
        const folder = getProject(projectId)?.primaryFolder;
        if (!folder) throw new Error('The conversation project has no folder.');
        return readDesignDocument(folder, args);
      }
      if (name === PROJECT_READ_NAME) {
        getProjectContextReceptor().ensureRegistered(projectId);
        return dispatchProjectRead(projectId, args);
      }
      if (name !== PROJECT_RELATIONS_NAME) return surface.dispatch(name, args, ctx);
      const { project, from, direction, depth } = args;
      if (project !== undefined && project !== projectId) throw new Error('Select the project in chat first.');
      if (typeof from !== 'string' || !from.trim()) throw new Error('A starting ID is required.');
      if (direction !== 'downstream' && direction !== 'upstream') throw new Error('Choose upstream or downstream.');
      const maxDepth = maxRelationDepth();
      if (typeof depth !== 'number' || !Number.isInteger(depth) || depth < 1 || depth > maxDepth) {
        throw new Error(`Depth must be an integer from 1 to ${maxDepth}.`);
      }
      getProjectContextReceptor().ensureRegistered(projectId);
      const knowledge = getProjectKnowledge();
      const { failed } = await knowledge.sync(projectId);
      const result = knowledge.relations(projectId, from, direction, depth);
      const quote = (cell: string) => `"${cell.replaceAll('"', '""')}"`;
      const csv = [
        ['Task', 'Relation path', 'Source'],
        ...result.rows.map((row) => [
          row.kind === 'unknown' ? `${row.id} (unknown ID)` : row.id,
          row.path.join(' → '),
          row.provenance.map((step) => step.map(({ file, sheet, row }) =>
            [file, sheet, `row ${row}`].filter(Boolean).join(' · ')).join(' / ')).join(' → '),
        ]),
      ].map((row) => row.map(quote).join(',')).join('\n');
      return {
        ...result, failedFiles: failed,
        content: [{ type: 'resource', resource: { uri: 'file:///project-relations.csv', mimeType: 'text/csv', text: csv } }],
      };
    },
  };
}
