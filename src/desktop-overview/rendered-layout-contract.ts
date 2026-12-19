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

/** A renderer snapshot, measured in device pixels. No page text or pixels enter the board. */
export interface LayoutCapture {
  readonly scale: number;
  readonly elements: readonly { dataEl?: string; visible: boolean; width: number }[];
}

/** Runs in the browser renderer (e.g. page.evaluate). Read the URL and boxes in one turn. */
export function captureLayoutView(page: {
  URL: string;
  defaultView: { devicePixelRatio: number } | null;
  querySelectorAll(selector: string): ArrayLike<{
    getBoundingClientRect(): { width: number; height: number };
    getAttribute(name: string): string | null;
    checkVisibility(options: { visibilityProperty: boolean }): boolean;
  }>;
} = document) {
  const scale = page.defaultView?.devicePixelRatio ?? 1;
  const elements = Array.from(page.querySelectorAll('[data-el]'), element => {
    const box = element.getBoundingClientRect();
    return {
      dataEl: element.getAttribute('data-el') ?? undefined,
      visible: box.width > 0 && box.height > 0 && element.checkVisibility({ visibilityProperty: true }),
      width: box.width * scale,
    };
  });
  return { url: page.URL, title: '', text: '', capture: { scale, elements } };
}

/** Keep all violations of a single target together, even when visibility also prevents measurement. */
export function capturedLayoutDifferences(contract: RenderedLayoutContract, capture: LayoutCapture) {
  if (!Number.isFinite(capture.scale) || capture.scale <= 0) throw new Error('Invalid screen scale');
  const targets = new Set([...contract.visible, ...contract.hidden, ...Object.keys(contract.minWidth)]);
  return [...targets].flatMap(dataEl => {
    const matches = capture.elements.filter(element => element.dataEl === dataEl);
    const element = matches[0];
    const problems = matches.length > 1 ? ['Multiple matches'] : checkRenderedLayout({
      visible: contract.visible.includes(dataEl) ? [dataEl] : [],
      hidden: contract.hidden.includes(dataEl) ? [dataEl] : [],
      minWidth: Object.hasOwn(contract.minWidth, dataEl) ? { [dataEl]: contract.minWidth[dataEl]! } : {},
    }, { [dataEl]: element && { visible: element.visible, width: element.width / capture.scale } });
    return problems.length ? [{ dataEl, detail: problems.join(' · ') }] : [];
  });
}
