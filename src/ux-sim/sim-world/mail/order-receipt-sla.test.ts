import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { doorsFor, orderRef, withOrderDoorPolicies } from '../../../msg/order-doors.js';
import { runOrderReceipt } from './order-receipt-sla.js';

test('ORDER-LEDGER-RECEIPT-SLA', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'order-receipt-'));
  try { expect(await runOrderReceipt({ universeRoot })).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('order doors recover from invalid YAML and reload all three policy sources', () => {
  const root = mkdtempSync(join(tmpdir(), 'order-policies-'));
  let time = Math.floor(Date.now() / 1000);
  const write = (name: string, yaml: string) => {
    const file = join(root, name);
    writeFileSync(file, yaml);
    time += 2;
    utimesSync(file, time, time);
  };
  try {
    withOrderDoorPolicies(root, () => {
      const policy = (prefix: string) => write('order-receipt.yaml',
        `act_ref_prefixes: ["${prefix}:", "lever:"]\norgan_doors_from: organs.yaml\nlever_doors_from: levers.yaml`);
      policy('act');
      write('organs.yaml', 'organs: {one: {decisions: {check: {owner: A}}}}');
      write('levers.yaml', 'door: {owner: B, ref_namespace: "lever:", intents: {run: {}}}');
      expect(orderRef('A', ['act:check'])?.owned).toBe(true);
      write('organs.yaml', 'organs: {one: {decisions: {check: {owner: C}}}}');
      expect(orderRef('A', ['act:check'])?.owned).toBe(false);
      write('levers.yaml', 'door: [');
      expect(doorsFor('C')).toBeNull();
      expect(orderRef('C', ['act:check'])).toBeNull();
      write('levers.yaml', 'door: {owner: C, ref_namespace: "lever:", intents: {run: {}}}');
      expect(orderRef('C', ['lever:run'])?.owned).toBe(true);
      policy('task');
      expect(orderRef('C', ['act:check'])).toBeNull();
      expect(orderRef('C', ['task:check'])?.owned).toBe(true);
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
