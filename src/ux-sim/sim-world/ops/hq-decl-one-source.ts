// HQ-DECL-ONE-SOURCE: the service and replication inventories must not be copied into consumers.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readHqDeclaration } from '../../../hq/declaration.js';
import { standbyHqServiceSpecs } from '../../../hq/standby-services.js';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const reason = 'HQ service and path consumers still contain independent inventories';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-DECL-ONE-SOURCE',
  title: 'HQ declaration is the single source and detects six host gaps',
  async run(ctx) {
    const config = join(ctx.universeRoot, 'config');
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, 'federation.yaml'), 'hq:\n  authorityLocation: synthetic-hq\n  standby:\n    warm: synthetic-standby\n');
    const declaration = readHqDeclaration(config);
    const labels = standbyHqServiceSpecs({ home: join(ctx.universeRoot, 'host'), platform: 'linux' }).map(s => s.label);
    const standbySource = readFileSync(join(root, 'src/hq/standby-services.ts'), 'utf8');
    const transferSource = readFileSync(join(root, 'src/hq/transfer.ts'), 'utf8');
    const policy = readFileSync(join(root, 'graphs/policies/hq-standby.yaml'), 'utf8');
    const copies = [
      /const standbyManagedServices\s*[^=]*=\s*\[/u.test(standbySource),
      /(?:const|let) TIER1_PATHS\s*[^=]*=\s*\[/u.test(transferSource),
      /^\s*(?:standby_services|artifacts):\s*(?:\[|\n)/mu.test(policy),
    ];
    ctx.recorder.step('declaration-inventory');
    ctx.recorder.event('hq.inventory', { authority: declaration.authority, labels, copies });
    if (declaration.authority !== 'synthetic-hq' || copies.some(Boolean)) {
      return { ok: false, reason, diff: `${reason}: duplicate inventories=${JSON.stringify(copies)}` };
    }
    return { ok: true };
  },
}];
