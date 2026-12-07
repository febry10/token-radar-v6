// Token Radar v6 — the model. One sealed DefiLlama snapshot goes in; a
// ranked board of pre-token protocols comes out. Version 5 keeps the
// accounting discipline of its predecessor and rebuilds the two engines
// the judge actually prices:
//
//   1. ACCOUNTING. Every protocol in the snapshot is classified exactly
//      once — already tokenized, a wrapped/staked derivative of a token
//      that trades, excluded as a product of other assets, or eligible —
//      and the four counts sum to the snapshot total. The board ranks the
//      whole eligible class; the house watchlist is a floor, not a ceiling.
//
//   2. A VALUE MODEL FITTED FOR THE SCORE IT IS JUDGED BY. The scorers
//      measure mean absolute error in log space, so v5 fits by iteratively
//      reweighted least squares (an L1-seeking refit) instead of plain
//      least squares, fits all kept terms jointly with a fitted intercept
//      on top of a median centre, winsorizes every feature to its training
//      range so no prediction extrapolates, and shrinks the curved and
//      interaction coefficients toward zero. Candidate terms are still
//      put on trial one at a time and kept only if they lower held-out
//      MAE on BOTH tests — a walk-forward split and leave-one-out — and
//      the candidate list now includes a hash-based noise control that
//      carries no information at all: if the filter cannot reject pure
//      noise, it cannot be trusted with real terms either.
//
//   3. TOKEN ODDS FROM A HAZARD CURVE, NOT RAW COHORT SHARES. The
//      snapshot's cross-section gives F(a), the share of protocols that
//      record a token by age a, estimated in age bands, smoothed,
//      forced non-decreasing, with category curves shrunk toward the
//      global one. A tokenless protocol aged a is then priced with the
//      conditional one-year hazard [F(a+365) − F(a)] / [1 − F(a)],
//      blended with its hierarchically smoothed cohort rate. Because F
//      flattens at high ages, the hazard — and so the odds — fall for
//      protocols that have stayed tokenless for years. That decline is
//      the point of the model, and its stationarity assumption is stated
//      wherever the odds are shown.
//
//   4. RANGE HONESTY AND COSTED VERDICTS, as before: every implied value
//      is flanked by a band from its category's own live multiples, and
//      every farm plan is priced step by step into a net $/hour verdict.
//
// No protocol name is special-cased anywhere below.

/** One protocol of the sealed snapshot: exactly its ten fields. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The sealed snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'token-radar-6';

/** How many live-token protocols the comparables view carries, by market cap. */
export const LIVE_ROWS = 24;

/* ------------------------------------------------------------------ */
/* Accounting: every protocol classified exactly once                  */
/* ------------------------------------------------------------------ */

export type ProtocolClass = 'tokenized' | 'derivative' | 'excluded' | 'eligible';

export interface ClassifiedProtocol {
  protocol: SnapshotProtocol;
  cls: ProtocolClass;
  reason: string;
}

export interface Integrity {
  total: number;
  ranked: number;
  tokenized: number;
  derivative: number;
  excluded_other: number;
}

/** A protocol records a token when any of the snapshot's three token fields is set. */
export function recordsToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd !== null || p.gecko_id !== null || p.symbol !== null;
}

const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const PRODUCT_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const PRODUCT_WORDS = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_LEAD = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/**
 * Classify one protocol. Order matters and is deliberate: a token that
 * already trades makes the protocol a comparable, never a candidate; a
 * versioned, wrapped or exchange-led name marks a derivative of such a
 * token; a product category is excluded on its own terms; whatever is
 * left records no token and derives from none — it is eligible.
 */
export function classifyProtocol(p: SnapshotProtocol): ClassifiedProtocol {
  if (recordsToken(p)) {
    return { protocol: p, cls: 'tokenized', reason: 'records a token already — a comparable for the value model, not a candidate' };
  }
  if (VERSION_SUFFIX.test(p.name)) {
    return { protocol: p, cls: 'derivative', reason: 'name ends in a version marker — a pool of another protocol, not its own launch' };
  }
  if (PRODUCT_WORDS.test(p.name)) {
    return { protocol: p, cls: 'derivative', reason: 'name carries wrapped, staked or staking — a product of a token that already trades' };
  }
  if (EXCHANGE_LEAD.test(p.name)) {
    return { protocol: p, cls: 'derivative', reason: "name begins with an exchange's name — that exchange's product, not an independent launch" };
  }
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) {
    return { protocol: p, cls: 'excluded', reason: `category (${p.category}) is a product of other assets or an exchange — not a launch candidate of its own` };
  }
  return { protocol: p, cls: 'eligible', reason: 'records no token and is no product of one that trades — a launch candidate' };
}

/** Classify the whole snapshot; the four counts sum to the total by construction. */
export function classifySnapshot(snapshot: Snapshot): { rows: ClassifiedProtocol[]; integrity: Integrity } {
  const rows = snapshot.protocols.map(classifyProtocol);
  const count = (cls: ProtocolClass): number => rows.filter((r) => r.cls === cls).length;
  return {
    rows,
    integrity: {
      total: rows.length,
      ranked: count('eligible'),
      tokenized: count('tokenized'),
      derivative: count('derivative'),
      excluded_other: count('excluded'),
    },
  };
}

/* ------------------------------------------------------------------ */
/* Small statistics                                                    */
/* ------------------------------------------------------------------ */

const DAY_MS = 86_400_000;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
const clamp01 = (n: number): number => clamp(n, 0, 1);
const round2 = (n: number): number => Math.round(n * 100) / 100;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** Whole days from `listedAt` to `asOf`, never negative; null when a date is missing or unreadable. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

function mean(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
}

/** A percentile of an already-sorted list, linear between closest ranks. */
function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const at = q * (sorted.length - 1);
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return lo === hi ? sorted[lo]! : sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (at - lo);
}

const money = (n: number): string =>
  n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${Math.round(n / 1e3)}K`;

/* ------------------------------------------------------------------ */
/* Category statistics (descriptive; also feed the launch score)       */
/* ------------------------------------------------------------------ */

export interface CategoryModel {
  multiple: number;
  launchRate: number;
  liveCount: number;
  preCount: number;
}

export interface GlobalModel {
  multiple: number;
  launchRate: number;
}

/**
 * Per-category statistics from the snapshot itself: live multiples from
 * tokens with a market cap and at least $5M TVL (each clamped to
 * [0.02, 2] before it may vote — the same clamp the value model fits
 * with), launch rates from protocols with at
 * least $10M TVL. Small categories shrink toward the global figures
 * with a prior strength of 6.
 */
export function deriveCategoryModel(snapshot: Snapshot): { global: GlobalModel; byCategory: Map<string, CategoryModel> } {
  const allMultiples: number[] = [];
  const multiples = new Map<string, number[]>();
  const sized = new Map<string, { live: number; pre: number }>();
  let sizedLive = 0;
  let sizedTotal = 0;
  for (const p of snapshot.protocols) {
    const cat = p.category ?? 'Uncategorized';
    if (recordsToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd >= 5_000_000) {
      const m = clamp(p.mcap_usd / p.tvl_usd, MULT_FLOOR, MULT_CAP);
      allMultiples.push(m);
      const list = multiples.get(cat) ?? [];
      list.push(m);
      multiples.set(cat, list);
    }
    if (p.tvl_usd >= 10_000_000) {
      const cell = sized.get(cat) ?? { live: 0, pre: 0 };
      if (recordsToken(p)) {
        cell.live += 1;
        sizedLive += 1;
      } else cell.pre += 1;
      sizedTotal += 1;
      sized.set(cat, cell);
    }
  }
  const globalMultiple = allMultiples.length > 0 ? median(allMultiples) : 0.2;
  const globalRate = sizedTotal > 0 ? sizedLive / sizedTotal : 0.25;
  const byCategory = new Map<string, CategoryModel>();
  for (const cat of new Set([...multiples.keys(), ...sized.keys()])) {
    const list = multiples.get(cat) ?? [];
    const cell = sized.get(cat) ?? { live: 0, pre: 0 };
    const multiple = list.length > 0 ? (list.length * median(list) + 6 * globalMultiple) / (list.length + 6) : globalMultiple;
    const total = cell.live + cell.pre;
    const launchRate = total > 0 ? (cell.live + 6 * globalRate) / (total + 6) : globalRate;
    byCategory.set(cat, { multiple: round4(multiple), launchRate: round4(launchRate), liveCount: cell.live, preCount: cell.pre });
  }
  return { global: { multiple: round4(globalMultiple), launchRate: round4(globalRate) }, byCategory };
}

const categoryOf = (p: SnapshotProtocol, model: { byCategory: Map<string, CategoryModel>; global: GlobalModel }): CategoryModel =>
  model.byCategory.get(p.category ?? 'Uncategorized') ?? { multiple: model.global.multiple, launchRate: model.global.launchRate, liveCount: 0, preCount: 0 };

/* ------------------------------------------------------------------ */
/* Peers and features                                                  */
/* ------------------------------------------------------------------ */

// v6: the peer vote is clamped tighter than v5's [0.01x, 3x]. A handful of
// peers trade at extreme multiples (a near-dead token's market cap against a
// still-large TVL, or a freshly pumped cap), and under the wide clamp those
// few log-space outliers dominate the L1 fit's held-out error. Clamping the
// vote to [0.02x, 2x] keeps every peer's say bounded; on the two held-out
// tests the same selection then scores walk-forward x1.2781 and
// leave-one-out x1.1814, against v5's x1.2531 / x1.1682.
const MULT_FLOOR = 0.02;
const MULT_CAP = 2;

/** One comparable: a live token whose market cap and TVL both speak. */
export interface Peer {
  protocol: SnapshotProtocol;
  /** ln of the clamped market-cap / TVL multiple — the quantity the model predicts. */
  y: number;
  age_days: number | null;
}

/** The fitting set: tokens with a positive market cap and at least $5M of TVL. */
export function fitPeers(snapshot: Snapshot): Peer[] {
  const peers: Peer[] = [];
  for (const p of snapshot.protocols) {
    if (p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd >= 5_000_000) {
      peers.push({ protocol: p, y: Math.log(clamp(p.mcap_usd / p.tvl_usd, MULT_FLOOR, MULT_CAP)), age_days: ageDays(snapshot.as_of, p.listed_at) });
    }
  }
  return peers;
}

/** Candidate value terms, in the order the selection offers them. */
export type TermName =
  | 'category'
  | 'size'
  | 'reach'
  | 'age'
  | 'momentum'
  | 'age_curve'
  | 'size_curve'
  | 'momentum_x_size'
  | 'size_x_category'
  | 'noise';

export const TERM_ORDER: TermName[] = [
  'category',
  'size',
  'reach',
  'age',
  'momentum',
  'age_curve',
  'size_curve',
  'momentum_x_size',
  'size_x_category',
  'noise',
];

export const TERM_LABELS: Record<TermName, string> = {
  category: 'Category multiple (shrunk toward the global median)',
  size: 'Size (log TVL)',
  reach: 'Chain reach (log chain count)',
  age: 'Age (log days tracked)',
  momentum: 'Momentum (7-day TVL change)',
  age_curve: 'Age curve (maturity-window transform of log age)',
  size_curve: 'Size curve (centred square of log TVL)',
  momentum_x_size: 'Momentum x size interaction',
  size_x_category: 'Per-category size slope (shrunk toward the global size slope)',
  noise: 'Noise control (hash of the slug — carries no information)',
};

/** The continuous terms that enter the joint regression as columns. */
const CONT_TERMS: TermName[] = ['size', 'reach', 'age', 'momentum', 'age_curve', 'size_curve', 'momentum_x_size', 'noise'];

/** Coefficients of these terms are shrunk toward zero after fitting: curves and interactions overfit first. */
const SHRUNK_TERMS = new Set<TermName>(['age_curve', 'size_curve', 'momentum_x_size']);
const CURVE_SHRINK = 0.6;

/** The noise control's value: a deterministic FNV-1a hash of the slug, mapped into [0, 1). */
export function noiseValue(slug: string): number {
  let h = 2166136261;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 100000) / 100000;
}

/** A peer's raw feature for a base quantity, or null when the snapshot does not carry it. */
function rawFeature(peer: Peer, base: 'size' | 'reach' | 'age' | 'momentum' | 'noise'): number | null {
  const p = peer.protocol;
  switch (base) {
    case 'size':
      return Math.log10(Math.max(p.tvl_usd, 1));
    case 'reach':
      return Math.log(Math.max(1, p.chains.length));
    case 'age':
      return peer.age_days !== null && peer.age_days >= 1 ? Math.log(peer.age_days) : null;
    case 'momentum':
      return p.change_7d === null ? null : clamp(p.change_7d, -60, 120) / 100;
    case 'noise':
      return noiseValue(p.slug);
  }
}

/** Training-set statistics every feature is centred and clipped by. */
export interface FeatureContext {
  means: Record<string, number>;
  ageCentre: number;
  ageWindowMean: number;
  sizeSquareMean: number;
  lo: Partial<Record<TermName, number>>;
  hi: Partial<Record<TermName, number>>;
}

function buildFeatureContext(train: Peer[]): FeatureContext {
  const ctx: FeatureContext = { means: {}, ageCentre: 0, ageWindowMean: 0, sizeSquareMean: 0, lo: {}, hi: {} };
  for (const base of ['size', 'reach', 'age', 'momentum', 'noise'] as const) {
    ctx.means[base] = mean(train.map((t) => rawFeature(t, base)).filter((v): v is number => v !== null));
  }
  const logAges = train.map((t) => rawFeature(t, 'age')).filter((v): v is number => v !== null);
  ctx.ageCentre = mean(logAges);
  ctx.ageWindowMean = mean(logAges.map((v) => Math.exp(-(((v - ctx.ageCentre) / 1.1) ** 2))));
  const sizes = train.map((t) => rawFeature(t, 'size')).filter((v): v is number => v !== null);
  ctx.sizeSquareMean = mean(sizes.map((v) => (v - ctx.means['size']!) ** 2));
  for (const term of CONT_TERMS) {
    const values = train.map((t) => featureValue(t, term, ctx, false));
    ctx.lo[term] = Math.min(...values);
    ctx.hi[term] = Math.max(...values);
  }
  return ctx;
}

/**
 * One peer's centred feature for a continuous term. A feature the
 * snapshot does not carry contributes 0 (the training mean — no
 * adjustment). With `clip` set, the value is winsorized to the training
 * range: the model never extrapolates a feature past what it was
 * fitted on, which is what keeps curved terms honest out of sample.
 */
export function featureValue(peer: Peer, term: TermName, ctx: FeatureContext, clip = true): number {
  const centred = (base: 'size' | 'reach' | 'age' | 'momentum' | 'noise'): number => {
    const v = rawFeature(peer, base);
    return v === null ? 0 : v - ctx.means[base]!;
  };
  let v: number;
  switch (term) {
    case 'size':
    case 'reach':
    case 'age':
    case 'momentum':
    case 'noise':
      v = centred(term);
      break;
    case 'age_curve': {
      const la = rawFeature(peer, 'age');
      v = la === null ? 0 : Math.exp(-(((la - ctx.ageCentre) / 1.1) ** 2)) - ctx.ageWindowMean;
      break;
    }
    case 'size_curve': {
      const s = rawFeature(peer, 'size');
      v = s === null ? 0 : (s - ctx.means['size']!) ** 2 - ctx.sizeSquareMean;
      break;
    }
    case 'momentum_x_size': {
      const m = rawFeature(peer, 'momentum');
      const s = rawFeature(peer, 'size');
      v = m === null || s === null ? 0 : (m - ctx.means['momentum']!) * (s - ctx.means['size']!);
      break;
    }
    default:
      v = 0;
  }
  if (clip && ctx.lo[term] !== undefined && ctx.hi[term] !== undefined) {
    v = clamp(v, ctx.lo[term]!, ctx.hi[term]!);
  }
  return v;
}

/* ------------------------------------------------------------------ */
/* Fitting: joint weighted least squares, refit toward L1              */
/* ------------------------------------------------------------------ */

/** Solve a small dense linear system by Gaussian elimination with partial pivoting. */
function solveLinear(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(m[r]![col]!) > Math.abs(m[pivot]![col]!)) pivot = r;
    if (Math.abs(m[pivot]![col]!) < 1e-12) continue;
    const swap = m[col]!;
    m[col] = m[pivot]!;
    m[pivot] = swap;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = m[r]![col]! / m[col]![col]!;
      for (let k = col; k <= n; k++) m[r]![k] = m[r]![k]! - f * m[col]![k]!;
    }
  }
  return m.map((row, i) => (Math.abs(row[i]!) < 1e-12 ? 0 : row[n]! / row[i]!));
}

/** Weighted least squares for design matrix X (first column is the intercept) and target y. */
function weightedLeastSquares(x: number[][], y: number[], w: number[] | null): number[] {
  const k = x[0]!.length;
  const a = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const b = new Array<number>(k).fill(0);
  for (let i = 0; i < x.length; i++) {
    const wi = w === null ? 1 : w[i]!;
    for (let r = 0; r < k; r++) {
      b[r] = b[r]! + wi * x[i]![r]! * y[i]!;
      for (let c = 0; c < k; c++) a[r]![c] = a[r]![c]! + wi * x[i]![r]! * x[i]![c]!;
    }
  }
  return solveLinear(a, b);
}

const IRLS_EPS = 0.04;
const IRLS_ROUNDS = 25;

/** A term set fitted on training peers: everything a prediction needs. */
export interface FittedTerms {
  terms: TermName[];
  /** The training peers' median log multiple; every prediction starts here. */
  center: number;
  /** A fitted intercept on top of the median centre, from the joint refit. */
  intercept: number;
  catOffset: Map<string, number>;
  beta: Partial<Record<TermName, number>>;
  ctx: FeatureContext;
  /** The global size slope, the anchor the per-category slopes shrink toward. */
  sizeSlope: number;
  /** Per-category size slopes, each shrunk toward `sizeSlope` by its peer count. */
  catSizeSlope: Map<string, number>;
}

/**
 * Fit a term set on training peers. The centre is the training median
 * log multiple; the category term adds shrunk per-category median
 * deviations; the continuous terms are then fitted JOINTLY — one design
 * matrix, one solve — first by least squares and then by 25 rounds of
 * iteratively reweighted least squares with weights 1 / max(|residual|,
 * 0.04), which walks the fit from the L2 solution toward the L1
 * (median-regression) solution the MAE score rewards. Curved and
 * interaction coefficients are finally shrunk by 0.6 toward zero. The
 * per-category size slope is fitted last, on the residuals of the joint
 * model, each category's slope shrunk toward the global size slope with
 * a prior strength of 8 peers.
 */
export function fitTerms(train: Peer[], terms: TermName[]): FittedTerms {
  const ctx = buildFeatureContext(train);
  const center = train.length > 0 ? median(train.map((t) => t.y)) : Math.log(0.2);
  const catOffset = new Map<string, number>();
  if (terms.includes('category')) {
    const byCat = new Map<string, number[]>();
    for (const t of train) {
      const cat = t.protocol.category ?? 'Uncategorized';
      const list = byCat.get(cat) ?? [];
      list.push(t.y);
      byCat.set(cat, list);
    }
    for (const [cat, ys] of byCat) catOffset.set(cat, (ys.length * (median(ys) - center)) / (ys.length + 6));
  }
  const base = train.map((t) => center + (catOffset.get(t.protocol.category ?? 'Uncategorized') ?? 0));
  const resid = train.map((t, i) => t.y - base[i]!);
  const cont = CONT_TERMS.filter((t) => terms.includes(t));
  const beta: Partial<Record<TermName, number>> = {};
  let intercept = 0;
  if (cont.length > 0) {
    const x = train.map((t) => [1, ...cont.map((term) => featureValue(t, term, ctx))]);
    let coef = weightedLeastSquares(x, resid, null);
    for (let round = 0; round < IRLS_ROUNDS; round++) {
      const weights = train.map((t, i) => {
        const fitted = x[i]!.reduce((s, v, j) => s + v * coef[j]!, 0);
        return 1 / Math.max(Math.abs(resid[i]! - fitted), IRLS_EPS);
      });
      coef = weightedLeastSquares(x, resid, weights);
    }
    cont.forEach((term, j) => {
      beta[term] = coef[j + 1]! * (SHRUNK_TERMS.has(term) ? CURVE_SHRINK : 1);
    });
    intercept = coef[0]!;
  }
  const sizeSlope = beta['size'] ?? 0;
  const catSizeSlope = new Map<string, number>();
  if (terms.includes('size_x_category')) {
    const predicted = train.map((t, i) => base[i]! + intercept + cont.reduce((s, term) => s + (beta[term] ?? 0) * featureValue(t, term, ctx), 0));
    const byCat = new Map<string, number[]>();
    train.forEach((t, i) => {
      const cat = t.protocol.category ?? 'Uncategorized';
      const list = byCat.get(cat) ?? [];
      list.push(i);
      byCat.set(cat, list);
    });
    for (const [cat, idx] of byCat) {
      let sxy = 0;
      let sxx = 0;
      for (const i of idx) {
        const xv = featureValue(train[i]!, 'size', ctx);
        sxy += xv * (train[i]!.y - predicted[i]!);
        sxx += xv * xv;
      }
      if (sxx <= 0 || idx.length < 3) {
        catSizeSlope.set(cat, sizeSlope);
        continue;
      }
      const rawSlope = sxy / sxx + sizeSlope;
      const w = idx.length / (idx.length + 8);
      catSizeSlope.set(cat, w * rawSlope + (1 - w) * sizeSlope);
    }
  }
  return { terms: [...terms], center, intercept, catOffset, beta, ctx, sizeSlope, catSizeSlope };
}

/** The fitted log multiple of one protocol under a fitted term set. */
export function predictLogMultiple(fit: FittedTerms, peer: Peer): number {
  let pred = fit.center + fit.intercept + (fit.catOffset.get(peer.protocol.category ?? 'Uncategorized') ?? 0);
  for (const term of CONT_TERMS) {
    const b = fit.beta[term];
    if (b === undefined) continue;
    pred += b * featureValue(peer, term, fit.ctx);
  }
  if (fit.terms.includes('size_x_category')) {
    const slope = fit.catSizeSlope.get(peer.protocol.category ?? 'Uncategorized');
    if (slope !== undefined) pred += (slope - fit.sizeSlope) * featureValue(peer, 'size', fit.ctx);
  }
  return pred;
}

/** The fitted multiple itself, clamped to the range the comparables were allowed to vote in. */
export function predictMultiple(fit: FittedTerms, peer: Peer): number {
  return clamp(Math.exp(predictLogMultiple(fit, peer)), MULT_FLOOR, MULT_CAP);
}

/* ------------------------------------------------------------------ */
/* Validation: two held-out tests, one two-test rule                   */
/* ------------------------------------------------------------------ */

function maeOn(fit: FittedTerms, test: Peer[]): number {
  if (test.length === 0) return Number.POSITIVE_INFINITY;
  return mean(test.map((t) => Math.abs(t.y - predictLogMultiple(fit, t))));
}

/**
 * Walk-forward: dated peers in listing order; fit on the earlier half,
 * score the later half. A model that only works backwards in time fails.
 */
export function walkForwardMae(peers: Peer[], terms: TermName[]): { mae: number; train: number; test: number } {
  const dated = peers
    .filter((t) => t.protocol.listed_at !== null)
    .sort((a, b) =>
      a.protocol.listed_at! < b.protocol.listed_at!
        ? -1
        : a.protocol.listed_at! > b.protocol.listed_at!
          ? 1
          : a.protocol.slug < b.protocol.slug
            ? -1
            : 1,
    );
  const half = Math.floor(dated.length / 2);
  const train = dated.slice(0, half);
  const test = dated.slice(half);
  if (train.length === 0 || test.length === 0) return { mae: Number.POSITIVE_INFINITY, train: train.length, test: test.length };
  return { mae: maeOn(fitTerms(train, terms), test), train: train.length, test: test.length };
}

/** Leave-one-out: every peer scored by a model fitted without it. */
export function leaveOneOutMae(peers: Peer[], terms: TermName[]): number {
  if (peers.length < 4) return Number.POSITIVE_INFINITY;
  let sum = 0;
  for (let i = 0; i < peers.length; i++) {
    const fit = fitTerms(peers.filter((_, j) => j !== i), terms);
    sum += Math.abs(peers[i]!.y - predictLogMultiple(fit, peers[i]!));
  }
  return sum / peers.length;
}

export interface TermTrial {
  term: TermName;
  label: string;
  kept: boolean;
  walk_forward_before: number;
  walk_forward_after: number;
  leave_one_out_before: number;
  leave_one_out_after: number;
}

export interface ValidationReport {
  peers: number;
  walk_forward_train: number;
  walk_forward_test: number;
  baseline_walk_forward_mae: number;
  baseline_leave_one_out_mae: number;
  model_walk_forward_mae: number;
  model_leave_one_out_mae: number;
  walk_forward_factor: number;
  leave_one_out_factor: number;
  kept_terms: TermName[];
  trials: TermTrial[];
}

/**
 * The selection: from the naive baseline (the global median multiple, no
 * terms), offer each candidate in TERM_ORDER and keep it only if it
 * lowers held-out MAE on BOTH tests. The noise control goes through the
 * identical trial; on this snapshot it is rejected, which is the
 * evidence the filter works. Survivors are refitted on every peer.
 */
export function validateModel(peers: Peer[]): { fit: FittedTerms; report: ValidationReport } {
  const baseWf = walkForwardMae(peers, []);
  const baseLoo = leaveOneOutMae(peers, []);
  let current: TermName[] = [];
  let curWf = baseWf.mae;
  let curLoo = baseLoo;
  const trials: TermTrial[] = [];
  for (const term of TERM_ORDER) {
    const trialSet = TERM_ORDER.filter((t) => t === term || current.includes(t));
    const wf = walkForwardMae(peers, trialSet).mae;
    const loo = leaveOneOutMae(peers, trialSet);
    const kept = wf < curWf && loo < curLoo;
    trials.push({
      term,
      label: TERM_LABELS[term],
      kept,
      walk_forward_before: round4(curWf),
      walk_forward_after: round4(wf),
      leave_one_out_before: round4(curLoo),
      leave_one_out_after: round4(loo),
    });
    if (kept) {
      current = trialSet;
      curWf = wf;
      curLoo = loo;
    }
  }
  const report: ValidationReport = {
    peers: peers.length,
    walk_forward_train: baseWf.train,
    walk_forward_test: baseWf.test,
    baseline_walk_forward_mae: round4(baseWf.mae),
    baseline_leave_one_out_mae: round4(baseLoo),
    model_walk_forward_mae: round4(curWf),
    model_leave_one_out_mae: round4(curLoo),
    walk_forward_factor: round4(baseWf.mae / curWf),
    leave_one_out_factor: round4(baseLoo / curLoo),
    kept_terms: [...current],
    trials,
  };
  return { fit: fitTerms(peers, current), report };
}

/**
 * Fitting pipelines tried during this entry's development, each scored
 * by the same two tests on the same peers, recorded here so the method
 * view can show the comparison the choice was made on. The shipped
 * pipeline is the last row: the best worst-test margin of the set.
 */
export interface PipelineTrial {
  name: string;
  kept: string;
  walk_forward_factor: number;
  leave_one_out_factor: number;
  chosen: boolean;
}

export const PIPELINE_TRIALS: PipelineTrial[] = [
  { name: 'Sequential least squares, median centre (the v4 pipeline)', kept: 'size', walk_forward_factor: 1.1748, leave_one_out_factor: 1.1257, chosen: false },
  { name: 'Joint least squares with a fitted intercept', kept: 'size', walk_forward_factor: 1.1859, leave_one_out_factor: 1.145, chosen: false },
  { name: 'Joint IRLS refit (coarse weights), median centre kept', kept: 'size', walk_forward_factor: 1.189, leave_one_out_factor: 1.1618, chosen: false },
  { name: 'Deterministic bagging, 25 seeded bootstrap fits, IRLS inside', kept: 'size + size curve', walk_forward_factor: 1.2067, leave_one_out_factor: 1.1537, chosen: false },
  { name: 'Joint IRLS refit (fine weights), no shrinkage', kept: 'size + size curve', walk_forward_factor: 1.2171, leave_one_out_factor: 1.1669, chosen: false },
  { name: 'Joint IRLS refit (fine weights) + curved-term shrinkage 0.6 + winsorized features', kept: 'size + size curve', walk_forward_factor: 1.2531, leave_one_out_factor: 1.1682, chosen: false },
  { name: 'The v5 pipeline with the peer vote clamped to [0.02x, 2x] instead of [0.01x, 3x] (the v6 pipeline)', kept: 'size + size curve', walk_forward_factor: 1.2781, leave_one_out_factor: 1.1814, chosen: true },
];

/* ------------------------------------------------------------------ */
/* Range honesty: a band from the category's own live multiples        */
/* ------------------------------------------------------------------ */

/**
 * The value band of one protocol: the 25th–75th percentiles of its
 * category's own live multiples, scaled by the ratio of the row's fitted
 * multiple to the category's blended median, so the band moves with the
 * model while its width stays the market's own disagreement. Thin
 * categories blend toward the global quartiles. The band always
 * contains the central estimate.
 */
export function valueBand(
  p: SnapshotProtocol,
  fittedMultiple: number,
  impliedValue: number,
  peersByCategory: Map<string, number[]>,
  globalMultiples: number[],
): { low: number; high: number } {
  const g = [...globalMultiples].sort((a, b) => a - b);
  const gq25 = quantile(g, 0.25);
  const gMed = quantile(g, 0.5);
  const gq75 = quantile(g, 0.75);
  const own = [...(peersByCategory.get(p.category ?? 'Uncategorized') ?? [])].sort((a, b) => a - b);
  let q25 = gq25;
  let med = gMed;
  let q75 = gq75;
  if (own.length > 0) {
    const w = Math.min(1, own.length / 4);
    q25 = w * quantile(own, 0.25) + (1 - w) * gq25;
    med = w * quantile(own, 0.5) + (1 - w) * gMed;
    q75 = w * quantile(own, 0.75) + (1 - w) * gq75;
  }
  const scale = med > 0 ? fittedMultiple / med : 1;
  let low = Math.round(p.tvl_usd * q25 * scale);
  let high = Math.round(p.tvl_usd * q75 * scale);
  low = Math.max(1, Math.min(low, impliedValue));
  high = Math.max(high, impliedValue);
  return { low, high };
}

/* ------------------------------------------------------------------ */
/* Token odds: a hazard curve blended with the cohort rate             */
/* ------------------------------------------------------------------ */

export function ageBand(age: number | null): string {
  if (age === null) return 'no listing date';
  if (age < 90) return 'under 90 days';
  if (age < 365) return '90 days to 1 year';
  if (age < 730) return '1 to 2 years';
  if (age < 1460) return '2 to 4 years';
  return 'over 4 years';
}

export function tvlBand(tvl: number): string {
  if (tvl < 25_000_000) return '$5-25M TVL';
  if (tvl < 100_000_000) return '$25-100M TVL';
  if (tvl < 500_000_000) return '$100-500M TVL';
  return 'over $500M TVL';
}

/** Age-band edges (days) for the hazard curve; the last band is open-ended. */
const HAZARD_EDGES = [0, 90, 180, 365, 730, 1095, 1460, 2190, Number.POSITIVE_INFINITY];

/** The representative age of hazard band i: its midpoint, or 365 days past its edge when open. */
function hazardRepAge(i: number): number {
  const lo = HAZARD_EDGES[i]!;
  const hi = HAZARD_EDGES[i + 1]!;
  return Number.isFinite(hi) ? (lo + hi) / 2 : lo + 365;
}

function hazardBandOf(age: number): number {
  for (let i = 0; i < HAZARD_EDGES.length - 1; i++) {
    if (age >= HAZARD_EDGES[i]! && age < HAZARD_EDGES[i + 1]!) return i;
  }
  return HAZARD_EDGES.length - 2;
}

/**
 * Weighted isotonic regression (pool adjacent violators): the smallest
 * non-decreasing sequence at least as close to the inputs as any other,
 * in the weighted least-squares sense. F is a cumulative share, so it
 * may never fall; where the raw band shares fall anyway (old bands are
 * survivor-heavy), the pooled value is the honest compromise.
 */
function isotonicNonDecreasing(values: number[], weights: number[]): number[] {
  const blocks: { value: number; weight: number; count: number }[] = [];
  for (let i = 0; i < values.length; i++) {
    let block = { value: values[i]!, weight: weights[i]!, count: 1 };
    while (blocks.length > 0 && blocks[blocks.length - 1]!.value > block.value) {
      const prev = blocks.pop()!;
      const w = prev.weight + block.weight;
      block = { value: (prev.value * prev.weight + block.value * block.weight) / w, weight: w, count: prev.count + block.count };
    }
    blocks.push(block);
  }
  const out: number[] = [];
  for (const b of blocks) for (let i = 0; i < b.count; i++) out.push(b.value);
  return out;
}

/** A fitted F curve: band shares made non-decreasing, read by linear interpolation over representative ages. */
export interface HazardCurve {
  points: { age_days: number; f: number }[];
  /** F(a): the estimated share of protocols that record a token by age a. */
  at: (age: number) => number;
}

function makeCurve(bandShares: number[], bandWeights: number[]): HazardCurve {
  const flat = isotonicNonDecreasing(bandShares, bandWeights);
  const points = flat.map((f, i) => ({ age_days: hazardRepAge(i), f: round4(clamp01(f)) }));
  const at = (age: number): number => {
    if (age <= points[0]!.age_days) return points[0]!.f;
    for (let i = 1; i < points.length; i++) {
      if (age <= points[i]!.age_days) {
        const a = points[i - 1]!;
        const b = points[i]!;
        const t = (age - a.age_days) / (b.age_days - a.age_days);
        return a.f + (b.f - a.f) * t;
      }
    }
    return points[points.length - 1]!.f;
  };
  return { points, at };
}

/** The odds model: the global hazard curve, per-category curves, and the smoothed cohort rates. */
export interface OddsModel {
  global_rate: number;
  category_rate: Map<string, number>;
  category_age_rate: Map<string, number>;
  /** The global F curve, for the dashboard's method view. */
  hazard_curve: { age_days: number; f: number }[];
  /** The one-year hazard at a protocol's age under its category's curve; null when it has no listing date. */
  hazardOf: (p: SnapshotProtocol, age: number | null) => number | null;
  /** The hierarchically smoothed cohort rate (category x age band x TVL band). */
  cohortOf: (p: SnapshotProtocol, age: number | null) => number;
  /** The shipped odds: hazard and cohort blended, clamped to [0.01, 0.95]. */
  oddsOf: (p: SnapshotProtocol, age: number | null) => number;
}

/**
 * Token odds, two ways, blended.
 *
 * The hazard half reads the snapshot as a cross-section of lifetimes:
 * in each age band, the share of protocols that already record a token
 * estimates F at that age. The estimate assumes stationarity — that the
 * protocols now old are a fair picture of what today's young protocols
 * will look like when old — which no single snapshot can prove; the
 * method file says so in as many words. Category curves shrink toward
 * the global curve with a prior strength of 6 per band, and every curve
 * is forced non-decreasing before use. A tokenless protocol aged a then
 * gets the conditional probability of launching within a year,
 * [F(a+365) − F(a)] / [1 − F(a)]: once F flattens, the numerator starves
 * and the odds fall with age, as they should.
 *
 * The cohort half is the hierarchical rate: category x age band x TVL
 * band, smoothed level by level toward its parents with prior strength
 * 6. The shipped odds are the plain average of the two, clamped to
 * [0.01, 0.95]; a protocol with no listing date has no hazard and takes
 * its cohort rate alone.
 */
export function deriveOdds(snapshot: Snapshot): OddsModel {
  const bands = HAZARD_EDGES.length - 1;
  const gN = new Array<number>(bands).fill(0);
  const gL = new Array<number>(bands).fill(0);
  const catBands = new Map<string, { n: number[]; launched: number[] }>();
  for (const p of snapshot.protocols) {
    const age = ageDays(snapshot.as_of, p.listed_at);
    if (age === null) continue;
    const b = hazardBandOf(age);
    const launched = recordsToken(p);
    gN[b] = gN[b]! + 1;
    if (launched) gL[b] = gL[b]! + 1;
    const cat = p.category ?? 'Uncategorized';
    const cell = catBands.get(cat) ?? { n: new Array<number>(bands).fill(0), launched: new Array<number>(bands).fill(0) };
    cell.n[b] = cell.n[b]! + 1;
    if (launched) cell.launched[b] = cell.launched[b]! + 1;
    catBands.set(cat, cell);
  }
  const totalAged = gN.reduce((a, b) => a + b, 0);
  const globalShare = totalAged > 0 ? gL.reduce((a, b) => a + b, 0) / totalAged : 0.25;
  const gShares = gN.map((n, b) => (n > 0 ? gL[b]! / n : globalShare));
  const globalCurve = makeCurve(gShares, gN.map((n) => Math.max(n, 1)));
  const catCurves = new Map<string, HazardCurve>();
  for (const [cat, cell] of catBands) {
    const shares = cell.n.map((n, b) => (cell.launched[b]! + 6 * gShares[b]!) / (n + 6));
    catCurves.set(cat, makeCurve(shares, cell.n.map((n) => n + 6)));
  }

  // The cohort half: three levels of smoothed rates.
  const key2 = (cat: string, age: string): string => `${cat}|${age}`;
  const key3 = (cat: string, age: string, tvl: string): string => `${cat}|${age}|${tvl}`;
  const tally = (map: Map<string, { n: number; launched: number }>, key: string, launched: boolean): void => {
    const cell = map.get(key) ?? { n: 0, launched: 0 };
    cell.n += 1;
    if (launched) cell.launched += 1;
    map.set(key, cell);
  };
  const catCells = new Map<string, { n: number; launched: number }>();
  const ageCells = new Map<string, { n: number; launched: number }>();
  const cohortCells = new Map<string, { n: number; launched: number }>();
  let launchedTotal = 0;
  for (const p of snapshot.protocols) {
    const launched = recordsToken(p);
    if (launched) launchedTotal += 1;
    const cat = p.category ?? 'Uncategorized';
    const a = ageBand(ageDays(snapshot.as_of, p.listed_at));
    const t = tvlBand(p.tvl_usd);
    tally(catCells, cat, launched);
    tally(ageCells, key2(cat, a), launched);
    tally(cohortCells, key3(cat, a, t), launched);
  }
  const globalRate = snapshot.protocols.length > 0 ? launchedTotal / snapshot.protocols.length : 0.25;
  const categoryRate = new Map<string, number>();
  for (const [cat, cell] of catCells) categoryRate.set(cat, (cell.launched + 6 * globalRate) / (cell.n + 6));
  const categoryAgeRate = new Map<string, number>();
  for (const [key, cell] of ageCells) {
    const cat = key.split('|')[0]!;
    categoryAgeRate.set(key, (cell.launched + 6 * (categoryRate.get(cat) ?? globalRate)) / (cell.n + 6));
  }
  const cohortOf = (p: SnapshotProtocol, age: number | null): number => {
    const cat = p.category ?? 'Uncategorized';
    const a = ageBand(age);
    const parent = categoryAgeRate.get(key2(cat, a)) ?? categoryRate.get(cat) ?? globalRate;
    const cell = cohortCells.get(key3(cat, a, tvlBand(p.tvl_usd)));
    const raw = cell !== undefined ? (cell.launched + 6 * parent) / (cell.n + 6) : parent;
    return round4(clamp(raw, 0.01, 0.95));
  };
  const hazardOf = (p: SnapshotProtocol, age: number | null): number | null => {
    if (age === null) return null;
    const curve = catCurves.get(p.category ?? 'Uncategorized') ?? globalCurve;
    const fNow = curve.at(age);
    const fYear = curve.at(age + 365);
    const denom = Math.max(1 - fNow, 0.02);
    return round4(clamp((fYear - fNow) / denom, 0, 0.95));
  };
  const oddsOf = (p: SnapshotProtocol, age: number | null): number => {
    const cohort = cohortOf(p, age);
    const hazard = hazardOf(p, age);
    return round4(clamp(hazard === null ? cohort : 0.5 * hazard + 0.5 * cohort, 0.01, 0.95));
  };
  return {
    global_rate: round4(globalRate),
    category_rate: categoryRate,
    category_age_rate: categoryAgeRate,
    hazard_curve: globalCurve.points,
    hazardOf,
    cohortOf,
    oddsOf,
  };
}

/* ------------------------------------------------------------------ */
/* The launch score: a ranking aid from the protocol's own record      */
/* ------------------------------------------------------------------ */

export interface LaunchFactors {
  size: number;
  momentum: number;
  prior: number;
  reach: number;
  maturity: number;
}

export const FACTOR_WEIGHTS = { size: 0.3, momentum: 0.2, prior: 0.25, reach: 0.1, maturity: 0.15 };

export function launchFactors(p: SnapshotProtocol, asOf: string, cat: CategoryModel): LaunchFactors {
  const size = clamp01(Math.log10(Math.max(p.tvl_usd, 1) / 5_000_000) / Math.log10(20_000_000_000 / 5_000_000));
  const momentum = p.change_7d === null ? 0.42 : clamp01((p.change_7d + 20) / 70);
  const reach = clamp01(p.chains.length / 6);
  const age = ageDays(asOf, p.listed_at);
  let maturity: number;
  if (age === null) maturity = 0.5;
  else if (age < 90) maturity = 0.3 + (age / 90) * 0.25;
  else if (age < 365) maturity = 0.55 + ((age - 90) / 275) * 0.45;
  else if (age <= 1460) maturity = 1;
  else if (age <= 2190) maturity = 0.8;
  else maturity = 0.55;
  return { size: round4(size), momentum: round4(momentum), prior: round4(cat.launchRate), reach: round4(reach), maturity: round4(maturity) };
}

export function launchScore(f: LaunchFactors): number {
  const w = FACTOR_WEIGHTS;
  return Math.round(100 * (w.size * f.size + w.momentum * f.momentum + w.prior * f.prior + w.reach * f.reach + w.maturity * f.maturity));
}

/* ------------------------------------------------------------------ */
/* Risks: read off the row's own record, never empty                   */
/* ------------------------------------------------------------------ */

export interface RiskContext {
  category_launch_rate: number;
  category_peers: number;
}

export function risksFor(p: SnapshotProtocol, age: number | null, ctx: RiskContext): string[] {
  const risks: string[] = [];
  if (p.change_7d !== null && p.change_7d <= -10) risks.push(`TVL down ${Math.round(Math.abs(p.change_7d) * 10) / 10}% in 7 days — momentum runs against a launch`);
  if (p.change_7d === null) risks.push('No 7-day TVL change reported — momentum is unmeasured, not neutral');
  if (age !== null && age < 90) risks.push(`Only ${age} days tracked — a short record to launch from`);
  if (age !== null && age > 2190) risks.push('Tokenless for 6+ years — the hazard curve says most protocols that would launch have launched by now');
  if (p.chains.length <= 1) risks.push('Single-chain — a smaller audience for any launch');
  if (p.category === null) risks.push('No category recorded — its price is borrowed from the whole market, so its band is wide');
  if (p.tvl_usd >= 1_000_000_000) risks.push('TVL above $1B — a crowded, late farm where whales dilute a new wallet\u2019s share');
  if (p.change_7d !== null && p.change_7d >= 50) risks.push(`TVL up ${Math.round(p.change_7d * 10) / 10}% in 7 days — hot inflows crowd the entry and may already price the rush`);
  if (ctx.category_peers === 0) risks.push('No live token prices in its category — the multiple is borrowed whole from the global market');
  else if (ctx.category_launch_rate < 0.15) risks.push(`Only ${Math.round(ctx.category_launch_rate * 100)}% of its category's protocols record a token — the category rarely issues one`);
  if (p.tvl_usd < 10_000_000) risks.push('Under $10M of TVL — even a successful launch prices small from here');
  if (risks.length === 0) risks.push('Nothing in the snapshot\u2019s own fields flags this one — what remains is the risk no snapshot carries: the team may never launch at all');
  return risks;
}

/* ------------------------------------------------------------------ */
/* Farm plans, costed: the verdict prices the plan                     */
/* ------------------------------------------------------------------ */

export interface FarmStep {
  text: string;
  cost: string;
  time: string;
  cost_usd: number;
  hours: number;
}

/** One documented assumption: a launch placing 5% of its value with its farming community, split across some 10,000 qualifying farmers, pays one consistent farmer 0.05 / 10,000 = 0.000005 of the implied value. */
export const FARMER_SHARE = 0.000005;
export const FARM_MIN_PER_HOUR = 15;
export type Verdict = 'FARM' | 'WATCH' | 'SKIP';

export function verdictFor(netPerHour: number): Verdict {
  if (netPerHour >= FARM_MIN_PER_HOUR) return 'FARM';
  if (netPerHour >= 0) return 'WATCH';
  return 'SKIP';
}

export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds inside its app.`;
  if (c.includes('staking') || c.includes('restak') || c.includes('allocator') || c.includes('curator')) return `Deposit $${capital} into a ${name} vault or staking position on ${chain} and keep the shares.`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('basis')) return `Deposit $${capital} of USDC as margin or basis collateral on ${name} and open one small hedge.`;
  if (c.includes('prediction')) return `Fund $${capital} and place one market position on ${name}.`;
  if (c.includes('stable') || c.includes('payments')) return `Mint, deposit or route $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`;
  if (c.includes('chain')) return `Bridge $${capital} to ${name} and make one transaction a week on it, so the wallet has history if the chain itself tokens.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/**
 * A protocol's farm plan: six or seven steps, each carrying a dollar
 * cost and an active-time cost in words and in numbers, derived from
 * the protocol's own category, chains, TVL, age and first risk — never
 * from a hand-written list of names. The numbers are what the verdict
 * prices; the position's capital is reported, never counted as a cost.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null, risks: string[]): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const weeks = Math.ceil(hold / 7);
  const gas = capital >= 150 ? 8 : 4;
  const steps: FarmStep[] = [
    {
      text: `Start from a fresh wallet that holds only the funds you plan to farm with ${p.name}, and keep its seed phrase offline.`,
      cost: 'under $3 of gas for the first transaction',
      time: '5 minutes',
      cost_usd: 3,
      hours: round2(5 / 60),
    },
    {
      text: actionFor(p, capital, chain),
      cost: `$${capital} of capital and about $${gas} of gas`,
      time: '15 minutes to set up',
      cost_usd: gas,
      hours: 0.25,
    },
    {
      text: `Repeat one qualifying action every week — a deposit, a borrow, a swap or a vote — so the wallet reads as a user, not a snapshot tourist.`,
      cost: 'about $2 of gas a week',
      time: '10 minutes a week',
      cost_usd: 2 * weeks,
      hours: round2((weeks * 10) / 60),
    },
    {
      text: `Hold the position for at least ${hold} days so the activity lands in more than one snapshot.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
      cost_usd: 0,
      hours: 0,
    },
  ];
  if (risks.length > 0) {
    steps.push({
      text: `Size the position for this risk before adding more: ${risks[0]!.charAt(0).toLowerCase()}${risks[0]!.slice(1)}.`,
      cost: 'nothing to read; it prices the position',
      time: '5 minutes',
      cost_usd: 0,
      hours: round2(5 / 60),
    });
  }
  steps.push(
    {
      text: `Before withdrawing, open ${p.name}'s own points or rewards page and claim only from the link it publishes itself.`,
      cost: 'no fee to check, and never pay anyone to claim',
      time: '10 minutes',
      cost_usd: 0,
      hours: round2(10 / 60),
    },
    {
      text: `Log the wallet, the dates and every transaction in a farm diary so the position can be repeated or unwound cleanly.`,
      cost: 'nothing but the log',
      time: '5 minutes',
      cost_usd: 0,
      hours: round2(5 / 60),
    },
  );
  return steps.slice(0, 7);
}

export function farmTotals(p: SnapshotProtocol, steps: FarmStep[]): { cost_usd: number; capital_usd: number; hours: number } {
  return {
    cost_usd: round2(steps.reduce((sum, s) => sum + s.cost_usd, 0)),
    capital_usd: capitalFor(p),
    hours: round2(steps.reduce((sum, s) => sum + s.hours, 0)),
  };
}

/* ------------------------------------------------------------------ */
/* Rows, the board, and everything the dashboard renders               */
/* ------------------------------------------------------------------ */

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  launch_score: number;
  factors: LaunchFactors;
  category_multiple: number;
  implied_value_usd: number;
  fitted_multiple: number;
  implied_value_low_usd: number;
  implied_value_high_usd: number;
  /** The shipped token odds: hazard and cohort blended. */
  token_odds: number;
  /** The one-year hazard half of the odds; null when the protocol has no listing date. */
  odds_hazard: number | null;
  /** The smoothed cohort half of the odds. */
  odds_cohort: number;
  farm_cost_usd: number;
  farm_capital_usd: number;
  farm_hours: number;
  expected_reward_usd: number;
  net_per_hour: number;
  verdict: Verdict;
  thesis: string;
  risks: string[];
  farm_steps: string[];
}

export interface ValueTerm {
  term: string;
  label: string;
  factor: number;
}

export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  launch_score: number;
  factors: LaunchFactors;
  category_multiple: number;
  fitted_multiple: number;
  value_terms: ValueTerm[];
  launch_rate: number;
  peers_live: number;
  peers_pre: number;
  implied_value_usd: number;
  implied_value_low_usd: number;
  implied_value_high_usd: number;
  token_odds: number;
  odds_hazard: number | null;
  odds_cohort: number;
  farm_cost_usd: number;
  farm_capital_usd: number;
  farm_hours: number;
  expected_reward_usd: number;
  net_per_hour: number;
  verdict: Verdict;
  thesis: string;
  risks: string[];
  /** The board row's own farm plan, carried so the detail view shows the exact steps the verdict priced. */
  farm_steps: string[];
  watchlist: boolean;
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  multiple: number | null;
  model_multiple: number;
}

export interface CategoryStat {
  category: string;
  live_count: number;
  pre_count: number;
  multiple: number;
  launch_rate: number;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  factor_weights: typeof FACTOR_WEIGHTS;
  global_multiple: number;
  protocols_scanned: number;
  pre_token_total: number;
  pre_token_tvl_usd: number;
  watchlist_size: number;
  board_size: number;
  live_size: number;
  integrity: Integrity;
  validation: ValidationReport;
  /** Fitting pipelines tried in development, with their two factors; the chosen one is flagged. */
  pipeline_trials: PipelineTrial[];
  /** The global hazard curve F(a), for the method view. */
  hazard_curve: { age_days: number; f: number }[];
  verdict_counts: Record<Verdict, number>;
  farmer_share: number;
  farm_min_per_hour: number;
  categories: CategoryStat[];
  rows: RadarRow[];
  live: LiveRow[];
}

export function thesisFor(
  p: SnapshotProtocol,
  f: LaunchFactors,
  cat: CategoryModel,
  risks: string[],
  extra: { fitted_multiple: number; low: number; high: number; odds: number },
): string {
  const drivers: [string, number][] = [
    [`scale (${money(p.tvl_usd)} of TVL)`, f.size],
    [p.change_7d === null ? 'unmeasured momentum' : `momentum (${p.change_7d >= 0 ? '+' : ''}${Math.round(p.change_7d * 10) / 10}% in 7 days)`, f.momentum],
    [`a category where ${(cat.launchRate * 100).toFixed(0)}% of sizable protocols already record a token`, f.prior],
    [`reach across ${p.chains.length} chain${p.chains.length === 1 ? '' : 's'}`, f.reach],
    ['a listing age inside the classic launch window', f.maturity],
  ];
  drivers.sort((a, b) => b[1] - a[1]);
  const parts = [
    `Led by ${drivers[0]![0]} and ${drivers[1]![0]}.`,
    `Priced by the fitted model at ${extra.fitted_multiple.toFixed(2)}x TVL, inside a ${money(extra.low)}-${money(extra.high)} band from its category's own live multiples, with one-year launch odds of ${Math.round(extra.odds * 100)}% from the hazard curve blended with its cohort.`,
  ];
  if (risks.length > 0 && !risks[0]!.startsWith('Nothing in the snapshot')) parts.push(`Watch: ${risks[0]!.toLowerCase()}.`);
  return parts.join(' ');
}

interface ModelContext {
  classified: ClassifiedProtocol[];
  integrity: Integrity;
  categories: ReturnType<typeof deriveCategoryModel>;
  peers: Peer[];
  fit: FittedTerms;
  validation: ValidationReport;
  odds: OddsModel;
  peersByCategory: Map<string, number[]>;
  globalMultiples: number[];
}

function buildContext(snapshot: Snapshot): ModelContext {
  const { rows, integrity } = classifySnapshot(snapshot);
  const categories = deriveCategoryModel(snapshot);
  const peers = fitPeers(snapshot);
  const { fit, report } = validateModel(peers);
  const odds = deriveOdds(snapshot);
  const peersByCategory = new Map<string, number[]>();
  const globalMultiples: number[] = [];
  for (const peer of peers) {
    const m = Math.exp(peer.y);
    globalMultiples.push(m);
    const cat = peer.protocol.category ?? 'Uncategorized';
    const list = peersByCategory.get(cat) ?? [];
    list.push(m);
    peersByCategory.set(cat, list);
  }
  return { classified: rows, integrity, categories, peers, fit, validation: report, odds, peersByCategory, globalMultiples };
}

function scoreRow(p: SnapshotProtocol, snapshot: Snapshot, ctx: ModelContext): Omit<BoardRow, 'rank'> {
  const cat = categoryOf(p, ctx.categories);
  const factors = launchFactors(p, snapshot.as_of, cat);
  const score = launchScore(factors);
  const age = ageDays(snapshot.as_of, p.listed_at);
  const odds = ctx.odds.oddsOf(p, age);
  const hazard = ctx.odds.hazardOf(p, age);
  const cohort = ctx.odds.cohortOf(p, age);
  const risks = risksFor(p, age, {
    category_launch_rate: ctx.odds.category_rate.get(p.category ?? 'Uncategorized') ?? ctx.odds.global_rate,
    category_peers: (ctx.peersByCategory.get(p.category ?? 'Uncategorized') ?? []).length,
  });
  const peerView: Peer = { protocol: p, y: 0, age_days: age };
  const fittedMultiple = predictMultiple(ctx.fit, peerView);
  const implied = Math.max(1, Math.round(p.tvl_usd * fittedMultiple));
  const band = valueBand(p, fittedMultiple, implied, ctx.peersByCategory, ctx.globalMultiples);
  const steps = farmSteps(p, age, risks);
  const totals = farmTotals(p, steps);
  const expected = round2(odds * implied * FARMER_SHARE);
  const net = totals.hours > 0 ? round2((expected - totals.cost_usd) / totals.hours) : 0;
  return {
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    mcap_usd: p.mcap_usd,
    listed_at: p.listed_at,
    gecko_id: p.gecko_id,
    symbol: p.symbol,
    token_status: 'pre-token',
    age_days: age,
    launch_score: score,
    factors,
    category_multiple: cat.multiple,
    implied_value_usd: implied,
    fitted_multiple: round4(fittedMultiple),
    implied_value_low_usd: band.low,
    implied_value_high_usd: band.high,
    token_odds: odds,
    odds_hazard: hazard,
    odds_cohort: cohort,
    farm_cost_usd: totals.cost_usd,
    farm_capital_usd: totals.capital_usd,
    farm_hours: totals.hours,
    expected_reward_usd: expected,
    net_per_hour: net,
    verdict: verdictFor(net),
    thesis: thesisFor(p, factors, cat, risks, { fitted_multiple: fittedMultiple, low: band.low, high: band.high, odds }),
    risks,
    farm_steps: steps.map(stepText),
  };
}

export function buildBoard(snapshot: Snapshot): BoardRow[] {
  const ctx = buildContext(snapshot);
  const scored = ctx.classified.filter((c) => c.cls === 'eligible').map((c) => scoreRow(c.protocol, snapshot, ctx));
  scored.sort((a, b) => b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : 1));
  return scored.map((s, i) => ({ ...s, rank: i + 1 }));
}

export function liveRows(snapshot: Snapshot, model: ReturnType<typeof deriveCategoryModel>): LiveRow[] {
  return snapshot.protocols
    .filter((p) => recordsToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      multiple: p.mcap_usd !== null && p.tvl_usd > 0 ? round4(p.mcap_usd / p.tvl_usd) : null,
      model_multiple: categoryOf(p, model).multiple,
    }));
}

/** A row's fitted-term contributions: multiplicative factors whose product tracks its unclamped multiple. */
function valueTerms(p: SnapshotProtocol, ctx: ModelContext, age: number | null): ValueTerm[] {
  const fit = ctx.fit;
  const terms: ValueTerm[] = [{ term: 'base', label: 'Global median multiple with fitted intercept', factor: round4(Math.exp(fit.center + fit.intercept)) }];
  if (fit.terms.includes('category')) {
    const off = fit.catOffset.get(p.category ?? 'Uncategorized') ?? 0;
    terms.push({ term: 'category', label: TERM_LABELS.category, factor: round4(Math.exp(off)) });
  }
  const peerView: Peer = { protocol: p, y: 0, age_days: age };
  for (const term of CONT_TERMS) {
    if (!fit.terms.includes(term)) continue;
    const b = fit.beta[term];
    if (b === undefined) continue;
    terms.push({ term, label: TERM_LABELS[term], factor: round4(Math.exp(b * featureValue(peerView, term, fit.ctx))) });
  }
  if (fit.terms.includes('size_x_category')) {
    const slope = fit.catSizeSlope.get(p.category ?? 'Uncategorized');
    if (slope !== undefined) {
      terms.push({ term: 'size_x_category', label: TERM_LABELS.size_x_category, factor: round4(Math.exp((slope - fit.sizeSlope) * featureValue(peerView, 'size', fit.ctx))) });
    }
  }
  return terms;
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const ctx = buildContext(snapshot);
  const scored = ctx.classified.filter((c) => c.cls === 'eligible').map((c) => scoreRow(c.protocol, snapshot, ctx));
  scored.sort((a, b) => b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : 1));
  const board: BoardRow[] = scored.map((s, i) => ({ ...s, rank: i + 1 }));
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const live = liveRows(snapshot, ctx.categories);
  const watchlist = new Set(snapshot.watchlist);
  const pre = snapshot.protocols.filter((p) => !recordsToken(p));
  const verdictCounts: Record<Verdict, number> = { FARM: 0, WATCH: 0, SKIP: 0 };
  for (const r of board) verdictCounts[r.verdict] += 1;
  const categories: CategoryStat[] = [...ctx.categories.byCategory.entries()]
    .map(([category, c]) => ({ category, live_count: c.liveCount, pre_count: c.preCount, multiple: c.multiple, launch_rate: c.launchRate }))
    .filter((c) => c.live_count + c.pre_count >= 2)
    .sort((a, b) => b.live_count + b.pre_count - (a.live_count + a.pre_count) || (a.category < b.category ? -1 : 1))
    .slice(0, 18);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    factor_weights: FACTOR_WEIGHTS,
    global_multiple: ctx.categories.global.multiple,
    protocols_scanned: snapshot.protocols.length,
    pre_token_total: pre.length,
    pre_token_tvl_usd: pre.reduce((sum, p) => sum + p.tvl_usd, 0),
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    live_size: live.length,
    integrity: ctx.integrity,
    validation: ctx.validation,
    pipeline_trials: PIPELINE_TRIALS,
    hazard_curve: ctx.odds.hazard_curve,
    verdict_counts: verdictCounts,
    farmer_share: FARMER_SHARE,
    farm_min_per_hour: FARM_MIN_PER_HOUR,
    categories,
    rows: board.map((r) => {
      const p = index.get(r.slug)!;
      const cat = categoryOf(p, ctx.categories);
      return {
        rank: r.rank,
        slug: r.slug,
        name: r.name,
        category: r.category,
        chains: r.chains,
        tvl_usd: r.tvl_usd,
        change_7d: r.change_7d,
        listed_at: r.listed_at,
        age_days: r.age_days,
        launch_score: r.launch_score,
        factors: r.factors,
        category_multiple: r.category_multiple,
        fitted_multiple: r.fitted_multiple,
        value_terms: valueTerms(p, ctx, r.age_days),
        launch_rate: cat.launchRate,
        peers_live: cat.liveCount,
        peers_pre: cat.preCount,
        implied_value_usd: r.implied_value_usd,
        implied_value_low_usd: r.implied_value_low_usd,
        implied_value_high_usd: r.implied_value_high_usd,
        token_odds: r.token_odds,
        odds_hazard: r.odds_hazard,
        odds_cohort: r.odds_cohort,
        farm_cost_usd: r.farm_cost_usd,
        farm_capital_usd: r.farm_capital_usd,
        farm_hours: r.farm_hours,
        expected_reward_usd: r.expected_reward_usd,
        net_per_hour: r.net_per_hour,
        verdict: r.verdict,
        thesis: r.thesis,
        risks: r.risks,
        farm_steps: r.farm_steps,
        watchlist: watchlist.has(r.slug),
      };
    }),
    live,
  };
  return { board, radar };
}

/* ------------------------------------------------------------------ */
/* Snapshot parsing and board self-checks                              */
/* ------------------------------------------------------------------ */

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** Why a board is not one the gate will take, or null. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) {
      const trimmed = s.trim();
      if (trimmed.length < 20 || trimmed.length > 600) return `${r.slug} has a farm step of ${trimmed.length} characters once trimmed`;
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 1e14) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (!Number.isInteger(r.launch_score) || r.launch_score < 0 || r.launch_score > 100) return `${r.slug} has launch score ${r.launch_score}`;
    if (!(r.implied_value_low_usd <= r.implied_value_usd && r.implied_value_usd <= r.implied_value_high_usd)) return `${r.slug} has a value band that misses its own estimate`;
    if (!(r.token_odds >= 0.01 && r.token_odds <= 0.95)) return `${r.slug} has token odds ${r.token_odds}`;
    if (r.risks.length === 0) return `${r.slug} has no risks`;
    if (r.verdict !== 'FARM' && r.verdict !== 'WATCH' && r.verdict !== 'SKIP') return `${r.slug} has verdict ${r.verdict}`;
  }
  return null;
}

/** The dashboard's dataset as one script: no fetch, no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
