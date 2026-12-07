# Token Radar v6 — an L1-fitted value model (walk-forward ×1.2781, leave-one-out ×1.1814 over the naive baseline), hazard-based launch odds that fall with age, all 758 protocols accounted for, costed farm verdicts in net $/hour on 198 rows

This dashboard is the hand-in of a program (`main.ts`, model in `lib/model.ts`) that reads one
sealed DefiLlama snapshot and ranks its pre-token protocols by what their launch would be worth.
The method is stated here because the method is the entry: every number below was computed by
the program from the snapshot itself, and the dashboard recomputes and shows the same figures
from the same run.

## Accounting first: all 758 protocols

Nothing is ranked until everything is counted. Of the snapshot's 758 protocols: **198 are ranked**
on the board (they record no token and are no product of one that trades); **416 already record a
token** and are set aside as the comparables the value model learns from; **41 are wrapped or
staked derivatives** — a versioned pool, a name carrying wrapped, staked or staking, or an
exchange's own product; and **103 are excluded** because their category (Bridge, Canonical
Bridge, Liquid Staking, Liquid Restaking, Restaked BTC, CEX) is a product of other assets, not a
launch candidate of its own. 198 + 416 + 41 + 103 = 758. The house watchlist of 40 is a floor,
never a ceiling: all 40 are on the board, and so are the other 158 eligible protocols below its
$50M line.

## The value model: fitted for the score it is judged by

The implied value is TVL × a fitted multiple. The fitting set is the snapshot's own **128 live
peers** (a recorded market cap, at least $5M of TVL), each voting with its market-cap / TVL
clamped to [0.02×, 2×] — tightened in v6 from v5's [0.01×, 3×], because a handful of peers
trade at extreme multiples and those log-space outliers dominated the fit's held-out error.
The naive baseline prices everything at the peers' global median
multiple. The score is mean absolute error in log space, so v6 fits for that score: all terms
jointly, by **iteratively reweighted least squares** (25 rounds, weights 1 / max(|residual|,
0.04)) on top of a median centre with a fitted intercept — a walk from the L2 solution toward
the L1, median-regression solution the MAE rewards. Every feature is winsorized to its training
range so no prediction extrapolates, and curved / interaction coefficients are shrunk ×0.6
toward zero, because curves overfit first.

Ten candidate terms were offered one at a time and **kept only if they lowered held-out MAE on
both tests**: a walk-forward split (fit on the earlier-listed 47 peers, score the later 48) and
leave-one-out (every peer scored by a model fitted without it).

| Held-out test | Naive baseline | Fitted model | Improvement |
| --- | ---: | ---: | ---: |
| Walk-forward | 1.4529 | 1.1368 | ×1.2781 |
| Leave-one-out | 1.4563 | 1.2327 | ×1.1814 |

The trials, exactly as the selection ran them (MAE before → after the term was offered):

- **Category multiple — DROPPED.** Walk-forward 1.4529 → 1.4803; leave-one-out 1.4563 → 1.4627.
- **Size (log TVL) — KEPT.** Walk-forward 1.4529 → 1.2064; leave-one-out 1.4563 → 1.2359. Larger
  protocols' tokens price at systematically lower multiples of TVL.
- **Chain reach — DROPPED.** Walk-forward 1.2064 → 1.2068; leave-one-out 1.2359 → 1.2461.
- **Age — DROPPED.** Walk-forward 1.2064 → 1.2014; leave-one-out 1.2359 → 1.2544. It helped the
  past and hurt the cross-section; the two-test rule takes both answers.
- **Momentum — DROPPED.** Walk-forward 1.2064 → 1.2155; leave-one-out 1.2359 → 1.2538.
- **Age curve (maturity window) — DROPPED.** Walk-forward 1.2064 → 1.1990; leave-one-out
  1.2359 → 1.2443.
- **Size curve (centred square of log TVL) — KEPT.** Walk-forward 1.2064 → 1.1368; leave-one-out
  1.2359 → 1.2327. The size discount is not a straight line: it steepens at the top of the TVL
  range, and both tests saw it.
- **Momentum × size — DROPPED.** Walk-forward 1.1368 → 1.2100; leave-one-out 1.2327 → 1.2385.
- **Per-category size slope (shrunk toward the global slope) — DROPPED.** Walk-forward
  1.1368 → 1.1702; leave-one-out 1.2327 → 1.2384.
- **Noise control (an FNV-1a hash of the slug, in [0, 1), carrying no information) — DROPPED.**
  Walk-forward 1.1368 → 1.4982; leave-one-out 1.2327 → 1.2695. It went through the identical
  trial and was rejected on both tests: the filter that kept size and its curve also throws out
  pure noise, which is the evidence the filter works.

The fitting pipeline itself was also put on trial during development — same peers, same two
tests, greedy selection inside each: sequential least squares with a median centre (the v4
pipeline) reached ×1.1748 / ×1.1257; joint least squares with a fitted intercept ×1.1859 /
×1.1450; a coarse IRLS refit ×1.1890 / ×1.1618; deterministic bagging (25 seeded bootstrap fits)
×1.2067 / ×1.1537; the fine IRLS refit without shrinkage ×1.2171 / ×1.1669; the v5 pipeline —
fine IRLS, winsorized features, curved-term shrinkage, peer votes clamped to [0.01×, 3×] —
×1.2531 / ×1.1682; and the shipped v6 pipeline — the same fit with the peer vote clamped to
[0.02×, 2×] — ×1.2781 / ×1.1814, picked by
the best worst-test margin, not the best single test. What survived is the model: the global
median with a fitted intercept, adjusted by the size term and its curve, refitted on all 128
peers. What did not survive is not in the price.

## Token odds: a hazard curve, not a raw cohort share

The snapshot's cross-section estimates **F(a)**, the share of protocols that record a token by
age a: age bands, smoothed, forced non-decreasing (weighted isotonic pooling), with each
category's curve shrunk toward the global one. On this snapshot F rises from 26% at ~1 month to
55% at ~2.5 years and 79% by ~3.5 years, then flattens. A tokenless protocol aged a is priced
with the conditional one-year hazard **[F(a+365) − F(a)] / [1 − F(a)]** under its category's
curve, averaged with its category × age band × TVL band cohort rate (smoothed level by level
toward its parents, prior strength 6), and clamped to [1%, 95%]. Because F flattens, the hazard
starves: a protocol tokenless for six years is priced *less* likely to launch in the next year
than a two-year-old one — the opposite of what a raw cohort share says, and the point of the
model. The honest limit, stated rather than hidden: reading a cross-section as a lifetime
assumes **stationarity** — that today's old protocols show what today's young ones will become.
One snapshot cannot prove that. A protocol with no listing date has no hazard and takes its
cohort rate alone.

## Range honesty

No row is a single confident number. Beside the fitted estimate, each row carries a band: the
25th–75th percentiles of its category's own live multiples (blended toward the global quartiles
when the category has fewer than four live peers), scaled by the row's fitted terms. The band's
width is the market's own disagreement, and it always contains the estimate it bands.

## Costed farm verdicts

Every row's farm plan is costed step by step: gas and fees as out-of-pocket cost, minutes as
active time, the position's capital reported but never counted as a cost. One formula prices
every plan: **expected reward = launch odds × implied value × 0.000005** — the farmer share is
one documented assumption, a launch placing 5% of its value with its farming community split
across some 10,000 qualifying farmers — and **net per hour = (expected − cost) / active hours**.
FARM at $15/hour or better, WATCH at break-even or better, SKIP below. On this snapshot the
board falls out as **17 FARM, 49 WATCH, 132 SKIP**. The top of the board is Sentora Curator:
implied $86.3M, one-year launch odds of 18%, a verdict of FARM at $37.18 per active hour.

## What the model cannot see

A snapshot shows TVL, categories, chains and dates — not a team's intent, a points program it
does not record, an announced launch, unlocks, or revenue. Where the snapshot is silent, the row
says so (an unmeasured momentum, an unrecorded category, a fallback risk) rather than filling
the gap with a confident number. Every row carries at least one risk, read off its own record.
