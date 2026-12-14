import { describe, expect, it } from 'vitest';
import { assumedLegacyPayment, calculateRevenueAmount } from '../db/orderRevenue.js';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalFileStore } from '../db/store.js';
import type { OrderTransactionRecord } from '../db/types.js';

function order(overrides: Partial<OrderTransactionRecord> = {}): OrderTransactionRecord {
  return {
    id: 'historical:LOG-0001',
    source: 'historical',
    customerId: null,
    customerKey: 'historical:legacy:LOG-0001',
    customerName: 'Test Customer',
    contactInfo: '',
    referenceCode: 'LOG-0001',
    orderItem: 'Sample print',
    quantity: 2,
    totalAmount: 400,
    paymentStatus: null,
    paidAmount: null,
    refundedAmount: 0,
    nonRefundableAmount: 0,
    paymentSource: null,
    revenueAmount: 0,
    status: 'Completed',
    orderDate: '2026-09-20T00:00:00.000Z',
    statusUpdatedAt: '2026-09-20T00:00:00.000Z',
    completedAt: '2026-09-20T00:00:00.000Z',
    createdAt: '2026-09-20T00:00:00.000Z',
    ...overrides,
  };
}

describe('order revenue calculation', () => {
  it('counts a completed imported order total only when its payment is missing', () => {
    expect(assumedLegacyPayment(order())).toEqual({ paidAmount: 400, paymentSource: 'legacy_assumed' });
    expect(assumedLegacyPayment(order({ paidAmount: 125 }))).toBeNull();
    expect(assumedLegacyPayment(order({ source: 'online' }))).toBeNull();
    expect(assumedLegacyPayment(order({ status: 'Pending' }))).toBeNull();
    expect(assumedLegacyPayment(order({ totalAmount: 0 }))).toBeNull();
  });

  it('counts only actual partial payments and subtracts refunds', () => {
    expect(calculateRevenueAmount({ status: 'In Progress', paidAmount: 125.5, refundedAmount: 25.25, nonRefundableAmount: 0 })).toBe(100.25);
  });

  it('does not count pending or unpaid orders without paid amounts', () => {
    expect(calculateRevenueAmount({ status: 'Pending', paidAmount: null, refundedAmount: 0, nonRefundableAmount: 0 })).toBe(0);
    expect(calculateRevenueAmount({ status: 'Pending', paidAmount: 400, refundedAmount: 0, nonRefundableAmount: 0, paymentSource: 'legacy_assumed' })).toBe(0);
  });

  it('counts only the retained non-refundable amount for canceled orders', () => {
    expect(calculateRevenueAmount({ status: 'Cancelled', paidAmount: 300, refundedAmount: 200, nonRefundableAmount: 25.5 })).toBe(25.5);
    expect(calculateRevenueAmount({ status: 'Cancelled', paidAmount: 300, refundedAmount: 300, nonRefundableAmount: 0 })).toBe(0);
  });

  it('synchronizes assumed legacy and recorded payment amounts in the shared transaction list without duplicating rows', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'rjhub-revenue-'));
    const storeFile = join(directory, 'store.json');
    try {
      writeFileSync(storeFile, JSON.stringify({
        historicalOrders: [
          { id: 'LOG-0001', referenceCode: 'LOG-0001', customerKey: 'legacy:LOG-0001', customerName: 'Settled History', orderItem: 'Print', quantity: 1, totalAmount: 450, orderDate: '2026-09-20', status: 'Completed', paymentStatus: null, paidAmount: null, createdAt: '2026-09-20T00:00:00.000Z' },
          { id: 'LOG-0002', referenceCode: 'LOG-0002', customerKey: 'legacy:LOG-0002', customerName: 'Unpaid Request', orderItem: 'Print', quantity: 1, totalAmount: 250, orderDate: '2026-09-21', status: 'Pending', paymentStatus: 'Unpaid', paidAmount: null, createdAt: '2026-09-21T00:00:00.000Z' },
          { id: 'LOG-0003', referenceCode: 'LOG-0003', customerKey: 'legacy:LOG-0003', customerName: 'Canceled Order', orderItem: 'Print', quantity: 1, totalAmount: 300, orderDate: '2026-09-22', status: 'Cancelled', paymentStatus: null, paidAmount: null, createdAt: '2026-09-22T00:00:00.000Z' },
        ],
      }), 'utf8');
      const store = new LocalFileStore(storeFile);
      let transactions = await store.listOrderTransactions();
      expect(transactions.map((transaction) => transaction.revenueAmount)).toEqual([0, 0, 450]);
      expect(transactions.find((transaction) => transaction.id === 'historical:LOG-0001')?.paymentSource).toBe('legacy_assumed');

      await store.recordOrderPayment({ transactionId: 'historical:LOG-0001', paidAmount: 200, refundedAmount: 50, nonRefundableAmount: 0, updatedByAdminId: 'admin-1' });
      await store.recordOrderPayment({ transactionId: 'historical:LOG-0001', paidAmount: 200, refundedAmount: 50, nonRefundableAmount: 0, updatedByAdminId: 'admin-1' });
      transactions = await store.listOrderTransactions();
      expect(transactions).toHaveLength(3);
      expect(transactions.find((transaction) => transaction.id === 'historical:LOG-0001')).toMatchObject({
        paidAmount: 200,
        refundedAmount: 50,
        revenueAmount: 150,
        paymentSource: 'recorded',
      });
      const savedSnapshot = JSON.parse(readFileSync(storeFile, 'utf8')) as { orderPayments: unknown[] };
      expect(savedSnapshot.orderPayments).toHaveLength(1);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
