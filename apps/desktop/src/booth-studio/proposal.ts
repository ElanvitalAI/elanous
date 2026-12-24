import pack from '../../../../graphs/policies/booth-studio-proposal.yaml';
import { boothScene, type BoothStudioPolicy, type StudioState } from './booth-model.js';
import { placeProp, type PropState } from './gen3d-props.js';

/** A snapshot: create this again after every change instead of caching quantities. */
export function proposalFacts(state: StudioState, props: PropState, policy: BoothStudioPolicy) {
  const scene = boothScene(state.dims, policy);
  const mm = pack.millimetres_per_metre;
  if (!Number.isFinite(mm) || mm <= 0) throw new Error('Invalid proposal unit policy');
  const panels = scene.panels.filter(panel => state.panels[panel.id]?.assetId).map(panel => ({
    id: panel.id, kind: panel.kind, widthMm: panel.size[0] * mm, heightMm: panel.size[1] * mm,
    assetId: state.panels[panel.id]!.assetId!,
  }));
  const furniture = props.props.map(prop => {
    const placement = placeProp(prop.bounds, prop.heightM, state.dims, prop.position, prop.rotationDeg, prop.name);
    return { id: prop.id, name: prop.name, kind: prop.shelfId ?? prop.name, xMm: placement.x * mm, zMm: placement.z * mm, widthMm: placement.halfX * 2 * mm,
      heightMm: prop.heightM * mm, depthMm: placement.halfZ * 2 * mm };
  });
  const wallAreaM2 = scene.parts.filter(part => part.id.endsWith('-wall'))
    .reduce((sum, wall) => sum + Math.max(wall.size[0], wall.size[2]) * wall.size[1], 0);
  const fascia = scene.parts.find(part => part.id === 'fascia-board');
  return { dimsMm: { width: state.dims.widthM * mm, depth: state.dims.depthM * mm, height: state.dims.heightM * mm },
    parts: scene.parts.map(part => ({ id: part.id, center: part.center.map(value => value * mm), size: part.size.map(value => value * mm) })),
    floorAreaM2: state.dims.widthM * state.dims.depthM, wallAreaM2,
    fasciaLengthM: fascia?.size[0] ?? 0, panels, furniture };
}

/** Prices are optional and are never inferred from the booth. */
export function proposalTotal(rows: readonly { quantity: number; price?: number }[]): number | undefined {
  const total = rows.reduce((sum, row) => {
    if (!Number.isFinite(row.quantity) || row.quantity < 0 || (row.price !== undefined && (!Number.isFinite(row.price) || row.price < 0))) {
      throw new Error('Invalid quantity or price');
    }
    return sum + row.quantity * (row.price ?? 0);
  }, 0);
  return rows.some(row => row.price === undefined) ? undefined : total;
}
