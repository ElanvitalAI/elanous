import { featureTable, mayUseFeature, type FeatureViewer } from '../members/feature-access-rules.js';

/** Filter the data-driven vendor columns without changing the source table. Missing policies fail closed. */
export function visibleCloudVendors<T extends { vendors: string[]; blocks: Array<{ clouds: Record<string, unknown> }> }>(table: T, viewer: FeatureViewer): T {
  const rows = viewer.table ?? featureTable;
  const keys = new Set([...table.vendors, ...table.blocks.flatMap(block => Object.keys(block.clouds))]);
  const allowed = new Set([...keys].filter(vendor => {
    const id = vendor === 'gcp' ? 'cloud-expansion' : `cloud-expansion-${vendor}`;
    const decision = mayUseFeature(id, viewer);
    return rows.some(row => row.id === id) && decision.allowed;
  }));
  return {
    ...table,
    vendors: table.vendors.filter(vendor => allowed.has(vendor)),
    blocks: table.blocks.map(block => ({ ...block, clouds: Object.fromEntries(Object.entries(block.clouds).filter(([vendor]) => allowed.has(vendor))) })),
  };
}
