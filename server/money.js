// Money block for the brain's money screen (operator 2026-12-29, PLAN_2027.md): Stripe is the only source of truth
// for money, read with THIS store's own key so the brain never holds a Stripe key. Totals only: no names, emails or
// card details leave the store. Cached 15 minutes (the brain reads hourly).
// Same rules as Outclip's studio/stripe_money.py and BCB's api/stripe_money.py; keep them in step.

const TTL_MS = 15 * 60 * 1000;
const IN = new Set(['charge', 'payment']);
const BACK = new Set(['refund', 'payment_refund', 'payment_failure_refund']);
// Money moving between your own Stripe balance and bank is not income or cost.
const SKIP = new Set(['payout', 'payout_cancel', 'payout_failure', 'transfer', 'transfer_cancel', 'transfer_failure',
  'topup', 'topup_reversal', 'reserve_transaction', 'connect_collection_transfer', 'anticipation_repayment']);
const PER_MONTH = { day: 365 / 12, week: 52 / 12, month: 1, year: 1 / 12 };
const LIVE = new Set(['active', 'trialing', 'past_due']);

const windowZero = () => ({ gross: 0, refunds: 0, fees: 0, net: 0, charges: 0 });

export async function computeMoney(stripe, now = new Date()) {
  const starts = {
    month: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    d30: new Date(now.getTime() - 30 * 864e5),
    d365: new Date(now.getTime() - 365 * 864e5),
    year: new Date(Date.UTC(now.getUTCFullYear(), 0, 1)),
  };
  const w = { month: windowZero(), d30: windowZero(), d365: windowZero(), year: windowZero() };
  const secs = (d) => Math.floor(d.getTime() / 1000);
  for await (const b of stripe.balanceTransactions.list({ created: { gte: secs(starts.d365) }, limit: 100 })) {
    if (SKIP.has(b.type)) continue;
    for (const [k, start] of Object.entries(starts)) {
      if (b.created * 1000 < start.getTime()) continue;
      const x = w[k];
      if (IN.has(b.type)) { x.gross += b.amount; x.charges += 1; }
      else if (BACK.has(b.type)) x.refunds -= b.amount;
      x.fees += b.fee - (b.type === 'stripe_fee' ? b.amount : 0);
      x.net += b.net;
    }
  }
  let mrr = 0, subscribers = 0, cancelling = 0;
  const payers = new Set(); // customers paying now: a live subscription, or a kept charge in the last 365 days
  for await (const s of stripe.subscriptions.list({ status: 'all', limit: 100 })) {
    if (!LIVE.has(s.status)) continue;
    subscribers += 1;
    payers.add(s.customer);
    if (s.cancel_at_period_end) cancelling += 1;
    for (const i of s.items.data) {
      const rec = i.price.recurring || {};
      mrr += ((i.price.unit_amount || 0) * (i.quantity || 1) * (PER_MONTH[rec.interval] ?? 1)) / (rec.interval_count || 1);
    }
  }
  for await (const ch of stripe.charges.list({ created: { gte: secs(starts.d365) }, limit: 100 })) {
    if (ch.status === 'succeeded' && !ch.refunded) payers.add(ch.customer || ch.id);
  }
  let started = 0, paid = 0;
  for await (const c of stripe.checkout.sessions.list({ created: { gte: secs(starts.d30) }, limit: 100 })) {
    started += 1;
    if (c.status === 'complete') paid += 1;
  }
  return { currency: 'usd', as_of: now.toISOString(), ...w, mrr_cents: Math.round(mrr), subscribers, paying_customers: payers.size, cancelling,
    checkouts_30d: { started, paid } };
}

let cache = null;
// The cached money block, or { error }: a Stripe hiccup must never break the metrics reply.
export async function moneySummary(stripe) {
  if (!stripe) return { error: 'no Stripe key' };
  if (cache && Date.now() - cache.at < TTL_MS) return cache.data;
  try {
    const data = await computeMoney(stripe);
    cache = { at: Date.now(), data };
    return data;
  } catch (e) {
    return { error: e?.type || e?.name || 'Error' };
  }
}
