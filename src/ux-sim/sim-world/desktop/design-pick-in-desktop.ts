import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyPickedEdit, handleDesignPickEvent, pickDesignElement } from '../../../../apps/desktop/src/design/apply-to-code.js';
import { createDesignBoard, type DesignSourceAnchor } from '../../../../apps/desktop/src/design/design-model.js';
import type { SimWorldScenario } from '../types.js';

const original = '.send { background: red; }\n.send-large { background: red; }\n';
const bounds = { x: 10, y: 20, width: 80, height: 32 };

function board(source?: DesignSourceAnchor) {
  return createDesignBoard({
    id: 'board-sim-pick', projectId: 'project-sim-pick', title: 'Desktop shell',
    frames: [{ id: 'frame-shell', title: 'Shell', stepId: null, device: 'desktop', width: 1280, height: 800, layers: [
      { id: 'layer-send', name: 'Send button', kind: 'button', tokenRefs: {}, dataEl: 'chat.send', ...(source ? { source } : {}) },
    ] }],
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-PICK-IN-DESKTOP',
  title: 'Desktop renderer pick, overlay and source map',
  async run(ctx) {
    const project = join(ctx.universeRoot, `design-pick-${ctx.seed}`);
    const file = join(project, 'src', 'shell.css');
    mkdirSync(join(project, 'src'), { recursive: true });
    writeFileSync(file, original);
    const mapped = board({ file: 'src/shell.css', selector: '.send' });

    const pick = pickDesignElement({ project, board: mapped }, { dataEl: 'chat.send', bounds });
    const core = pick.status === 'picked' && pick.layerId === 'layer-send'
      && pick.overlay?.selector === '[data-el="chat.send"]' && pick.overlay.label === 'Send button · chat.send'
      && pick.sourceAnchor?.file === file && pick.sourceAnchor.selector === '.send'
      && applyPickedEdit(project, pick, { background: 'blue' }).status === 'applied'
      && readFileSync(file, 'utf8') === '.send { background: blue; }\n.send-large { background: red; }\n';

    const bareProject = join(ctx.universeRoot, `design-pick-bare-${ctx.seed}`);
    const bareFile = join(bareProject, 'src', 'shell.css');
    mkdirSync(join(bareProject, 'src'), { recursive: true });
    writeFileSync(bareFile, original);
    const bare = pickDesignElement({ project: bareProject, board: board() }, { dataEl: 'chat.send', bounds });
    const unknown = pickDesignElement({ project: bareProject, board: mapped }, { dataEl: 'chat.unknown', bounds });
    const edge = bare.status === 'picked' && bare.sourceAnchor === null
      && applyPickedEdit(bareProject, bare, { background: 'blue' }).status === 'unmatched'
      && unknown.status === 'unmapped'
      && readFileSync(bareFile, 'utf8') === original && !existsSync(join(bareProject, '.elanous'));

    const event = handleDesignPickEvent({ type: 'design.pick.requested', project, board: JSON.parse(JSON.stringify(mapped)), dataEl: 'chat.send', bounds, properties: { background: 'green' } });
    const universe = event.pick.status === 'picked' && event.apply?.status === 'applied'
      && readFileSync(file, 'utf8') === '.send { background: green; }\n.send-large { background: red; }\n';

    ctx.recorder.event('design.pick.observed', { status: pick.status, reason: pick.reason, layerId: pick.layerId ?? null, edgeStatus: bare.status, eventApply: event.apply?.status ?? null });
    return core && edge && universe ? { ok: true } : { ok: false, diff: `core=${core} edge=${edge} universe=${universe} pick=${JSON.stringify(pick)} event=${JSON.stringify(event)}` };
  },
}];
