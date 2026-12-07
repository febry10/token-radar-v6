# Token Radar v6

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/febry10/token-radar-v6/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/febry10/token-radar-v6/reward.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Entry for the make.fun bounty [token-radar-01 — "Build the best token launch radar"](https://make.fun/bounty/token-radar-01).

A program (`main.ts`, model in `lib/model.ts`, Node 22, standard library only, no network) reads the sealed DefiLlama snapshot, accounts for all **758** of its protocols (198 ranked, 416 already tokenized, 41 derivatives, 103 excluded products), and ranks the full eligible class of pre-token protocols by implied value — all 40 watchlist protocols included.

## Method in brief

- **Value model, fitted for its score.** Peers are the snapshot's own 128 live tokens (mcap > 0, TVL ≥ $5M), each voting with its mcap/TVL clamped to [0.02×, 2×] — tightened in v6 from v5's [0.01×, 3×], because a handful of peers trade at extreme multiples and those log-space outliers dominated the fit's held-out error. Terms are fitted jointly by iteratively reweighted least squares (an L1-seeking refit, because the score is MAE in log space) on a median centre with a fitted intercept; features are winsorized to their training range and curved/interaction coefficients are shrunk ×0.6. Ten candidate terms — category, size, reach, age, momentum, an age curve, a size curve, momentum×size, per-category size slopes, and a hash-of-slug **noise control** — were each kept only if they lowered held-out MAE on **both** a walk-forward split and leave-one-out. Kept: **size** and the **size curve**. The noise control was rejected on both tests (walk-forward 1.1368 → 1.4982), which is the evidence the filter works.
- **Final validation factors: walk-forward ×1.2781, leave-one-out ×1.1814** over the naive global-median baseline (baseline MAE 1.4529 / 1.4563 → model 1.1368 / 1.2327). v5's wider clamp scored ×1.2531 / ×1.1682 under the same protocol; the v4 pipeline (sequential least squares) scored ×1.1748 / ×1.1257.
- **Token odds from a hazard curve.** F(a) — the share of protocols tokenized by age a — is estimated from the cross-section in age bands, smoothed, forced non-decreasing, with category curves shrunk toward the global curve. A tokenless protocol aged a gets the one-year hazard [F(a+365) − F(a)] / [1 − F(a)], averaged with its hierarchically smoothed cohort rate and clamped to [1%, 95%]. Odds therefore *fall* for protocols that have stayed tokenless for years. The stationarity assumption this requires is stated in the method file, not hidden.
- **Range honesty.** Every implied value is flanked by a low–high band from its category's own live multiples' quartiles, scaled by the row's fitted terms; the band always contains the estimate.
- **Costed farm verdicts.** Each plan's steps carry a dollar cost and active time; expected reward = odds × implied value × 0.000005 (the documented farmer share); net $/hour decides FARM (≥ $15/h), WATCH (≥ break-even) or SKIP. Position capital is reported separately, never counted as a cost. On this snapshot: **17 FARM, 49 WATCH, 132 SKIP**. Top of the board: Sentora Curator, implied $86,324,487, odds 17.7%, FARM at $37.18/h.

The full method, with every term trial and the pipeline comparison, lives in `dashboard/00-method.md` and is rendered by the dashboard itself.

## Run it

```
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to-snapshot.json>
```

Writes `board.json`, `data.js`, `dashboard/`, `screenshots/` and `dossier.json` (last) to the output directory. Two runs write identical bytes.

## License

MIT — see `LICENSE`.
