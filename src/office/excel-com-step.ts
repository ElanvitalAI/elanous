/** Office relay unit boundary. The sub-captain owns target/handle resolution,
 * HTTPS/Kerberos, JEA admission and private PS runtime selection. No shell text,
 * credentials, workbook paths or process-kill capability cross this boundary.
 * Adapter prerequisite: WIN-PS-FANOUT-SUBCAPTAIN / WINDOWS-PS-AUTOMATION.
 */
export type ExcelValue = string | number | boolean | null;
export interface ExcelStep {
  targetHandle: string;
  workbookHandle: string;
  sheet: string;
  range: string;
  writes: readonly { cell: string; value: ExcelValue }[];
}
export interface ExcelComSession {
  /** Adapter must open exclusively; never attach to a user's Excel instance.
   * Disable macros/link updates/prompts; reject read-only opens as workbook-locked.
   * Values are literal Value2 data, never formulas. */
  write(cell: string, value: ExcelValue): Promise<void>;
  read(range: string): Promise<ExcelValue[][]>;
  /** Save, close the owned workbook, then hash its final bytes on the target. */
  saveCloseAndHash(): Promise<string>;
  /** Release only owned COM references, without saving on failure. Never kill Excel. */
  release(): Promise<void>;
}
export interface ExcelComPort {
  open(request: Pick<ExcelStep, 'targetHandle' | 'workbookHandle' | 'sheet'>): Promise<ExcelComSession>;
}
export type ExcelFailure = 'missing-app' | 'workbook-locked' | 'needs-human' | 'failed';
export class ExcelComError extends Error {
  constructor(readonly code: ExcelFailure) { super(code); }
}
/** Versioned handoff row: no local paths or raw exception text. */
export type ExcelRelayRow = {
  schema: 'office-relay-excel@1';
  status: 'completed';
  route: 'handoff';
  table: ExcelValue[][];
  fileHash: { algorithm: 'sha256'; value: string };
} | {
  schema: 'office-relay-excel@1';
  status: ExcelFailure;
  route: 'card' | 'retry-later';
};

export async function runExcelComStep(step: ExcelStep, port: ExcelComPort): Promise<ExcelRelayRow> {
  let session: ExcelComSession | undefined;
  let result: ExcelRelayRow;
  try {
    session = await port.open({ targetHandle: step.targetHandle, workbookHandle: step.workbookHandle, sheet: step.sheet });
    for (const write of step.writes) await session.write(write.cell, write.value);
    const table = await session.read(step.range);
    const hash = await session.saveCloseAndHash();
    if (!/^[a-f0-9]{64}$/i.test(hash)) throw new ExcelComError('failed');
    result = { schema: 'office-relay-excel@1', status: 'completed', route: 'handoff', table,
      fileHash: { algorithm: 'sha256', value: hash.toLowerCase() } };
  } catch (error) {
    const status = error instanceof ExcelComError ? error.code : 'failed';
    result = { schema: 'office-relay-excel@1', status, route: status === 'workbook-locked' ? 'retry-later' : 'card' };
  } finally {
    if (session) {
      try { await session.release(); }
      catch { result = { schema: 'office-relay-excel@1', status: 'needs-human', route: 'card' }; }
    }
  }
  return result!;
}
