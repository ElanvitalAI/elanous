export interface RenderedLayoutContract {
  readonly visible: readonly string[];
  readonly hidden: readonly string[];
  readonly minWidth: Readonly<Record<string, number>>;
}

/** Measure selectors in the actual Playwright page before checking the contract. */
export async function checkRenderedPageLayout(
  page: { locator(selector: string): { count(): Promise<number>; isVisible(): Promise<boolean>; boundingBox(): Promise<{ width: number } | null> } },
  contract: RenderedLayoutContract,
  selectors: Readonly<Record<string, string>>,
): Promise<string[]> {
  const regions: Record<string, { visible: boolean; width: number }> = {};
  const failures: string[] = [];
  for (const id of new Set([...contract.visible, ...contract.hidden, ...Object.keys(contract.minWidth)])) {
    const selector = selectors[id];
    if (!selector) continue;
    const locator = page.locator(selector);
    const count = await locator.count();
    if (count > 1) failures.push(`${id} must match exactly one element (found ${count})`);
    if (count !== 1) continue;
    const visible = await locator.isVisible();
    const box = visible ? await locator.boundingBox() : null;
    regions[id] = { visible, width: box?.width ?? Number.NaN };
  }
  return [...failures, ...checkRenderedLayout(contract, regions)];
}

/** Compare measured renderer regions with a caller-supplied layout contract. */
export function checkRenderedLayout(
  contract: { readonly visible: readonly string[]; readonly hidden: readonly string[]; readonly minWidth: Readonly<Record<string, number>> },
  regions: Readonly<Record<string, { readonly visible: boolean; readonly width: number } | undefined>>,
): string[] {
  const failures: string[] = [];
  for (const id of contract.visible) if (!regions[id]?.visible) failures.push(`${id} must be visible`);
  for (const id of contract.hidden) {
    if (!regions[id]) failures.push(`${id} is missing`);
    else if (regions[id].visible) failures.push(`${id} must be hidden`);
  }
  for (const [id, min] of Object.entries(contract.minWidth)) {
    const region = regions[id];
    if (!region || !region.visible || !Number.isFinite(region.width)) failures.push(`${id} width is unavailable`);
    else if (region.width < min) failures.push(`${id} width ${region.width} is below ${min}`);
  }
  return failures;
}
