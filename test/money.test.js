// The money block the brain's money screen reads (server/money.js), with Stripe faked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeMoney, moneySummary } from '../server/money.js';

const list = (rows) => () => ({ async *[Symbol.asyncIterator]() { yield* rows; } });
const ts = (y, m, d) => Math.floor(Date.UTC(y, m - 1, d) / 1000);

test('net, refunds, fees, monthly revenue and checkouts', async () => {
  const stripe = {
    balanceTransactions: { list: list([
      { type: 'charge', amount: 2900, fee: 114, net: 2786, created: ts(2026, 12, 29) },
      { type: 'refund', amount: -2900, fee: 0, net: -2900, created: ts(2026, 12, 29) },
      { type: 'charge', amount: 6900, fee: 230, net: 6670, created: ts(2026, 11, 15) },
      { type: 'payout', amount: -6670, fee: 0, net: -6670, created: ts(2026, 12, 1) },
    ]) },
    subscriptions: { list: list([
      { status: 'active', cancel_at_period_end: false, customer: 'cus_a', items: { data: [{ price: { unit_amount: 9900, recurring: { interval: 'year', interval_count: 1 } }, quantity: 1 }] } },
      { status: 'canceled', cancel_at_period_end: false, items: { data: [{ price: { unit_amount: 500, recurring: { interval: 'month' } }, quantity: 1 }] } },
    ]) },
    checkout: { sessions: { list: list([{ status: 'complete' }, { status: 'expired' }]) } },
    charges: { list: list([{ status: 'succeeded', refunded: true, customer: 'cus_x', id: 'ch_1' }, { status: 'succeeded', refunded: false, customer: null, id: 'ch_2' }]) },
  };
  const m = await computeMoney(stripe, new Date(Date.UTC(2026, 11, 30, 12)));
  assert.deepEqual(m.month, { gross: 2900, refunds: 2900, fees: 114, net: -114, charges: 1 });
  assert.equal(m.d365.charges, 2);
  assert.equal(m.d365.net, 6556);
  assert.equal(m.mrr_cents, 825);
  assert.equal(m.subscribers, 1);
  assert.equal(m.paying_customers, 2);
  assert.deepEqual(m.checkouts_30d, { started: 2, paid: 1 });
});

test('no Stripe or a Stripe error never breaks the reply', async () => {
  assert.deepEqual(await moneySummary(null), { error: 'no Stripe key' });
  const broken = { balanceTransactions: { list: () => { throw Object.assign(new Error('x'), { type: 'StripeConnectionError' }); } } };
  assert.deepEqual(await moneySummary(broken), { error: 'StripeConnectionError' });
});
