import type { OrderPaymentOrigin, OrderTransactionRecord } from './types.js';

export interface RevenueAmounts {
  status: OrderTransactionRecord['status'];
  paidAmount: number | null;
  refundedAmount: number;
  nonRefundableAmount: number;
  paymentSource?: OrderPaymentOrigin | null;
}

export function calculateRevenueAmount(amounts: RevenueAmounts): number {
  const paid = Number.isFinite(amounts.paidAmount) ? Math.max(0, amounts.paidAmount ?? 0) : 0;
  const refunded = Number.isFinite(amounts.refundedAmount) ? Math.max(0, amounts.refundedAmount) : 0;
  const retained = Number.isFinite(amounts.nonRefundableAmount) ? Math.max(0, amounts.nonRefundableAmount) : 0;
  const assumedLegacyPending = amounts.paymentSource === 'legacy_assumed' && amounts.status !== 'Completed';
  const net = amounts.status === 'Cancelled'
    ? retained
    : assumedLegacyPending ? 0 : Math.max(paid - refunded, 0);
  return Math.round((net + Number.EPSILON) * 100) / 100;
}

export function assumedLegacyPayment(order: OrderTransactionRecord): {
  paidAmount: number;
  paymentSource: OrderPaymentOrigin;
} | null {
  if ((order.source !== 'historical' && order.source !== 'legacy') || order.status !== 'Completed') return null;
  if (order.paidAmount !== null || order.totalAmount === null || !Number.isFinite(order.totalAmount) || order.totalAmount <= 0) return null;
  return { paidAmount: order.totalAmount, paymentSource: 'legacy_assumed' };
}
