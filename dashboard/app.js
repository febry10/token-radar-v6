/* Token Radar v6 dashboard. Renders window.RADAR (written beside this page
   by main.ts) with no network: a sortable, filterable board of pre-token
   protocols, a detail view per protocol, and a method view that prints the
   value model's held-out evidence, every term trial (the rejected noise
   control included), the pipeline comparison, and the hazard-odds method. */
(function () {
  'use strict';
  var D = window.RADAR;
  var main = document.getElementById('board');
  if (!D || !main) return;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function money(n) {
    if (n == null) return '—';
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(0) + 'K';
    return '$' + Math.round(n);
  }
  function pct(x) { return x == null ? '—' : Math.round(x * 100) + '%'; }
  function chg(x) {
    if (x == null) return '<span class="cat">n/a</span>';
    var cls = x >= 0 ? 'pos' : 'neg';
    return '<span class="' + cls + '">' + (x >= 0 ? '+' : '') + (Math.round(x * 10) / 10) + '%</span>';
  }

  /* View state lives in the hash so every view is linkable and printable:
     #detail=<slug>, #verdict=FARM, #cat=<category>, #watch=1, #q=<text>, #sort=<key> */
  function state() {
    var h = {};
    (location.hash || '').replace(/^#/, '').split('&').forEach(function (kv) {
      var i = kv.indexOf('=');
      if (i > 0) h[decodeURIComponent(kv.slice(0, i))] = decodeURIComponent(kv.slice(i + 1));
    });
    return { detail: h.detail || '', verdict: h.verdict || '', cat: h.cat || '', watch: h.watch === '1', q: h.q || '', sort: h.sort || 'rank' };
  }
  function setHash(patch) {
    var s = state();
    Object.keys(patch).forEach(function (k) { s[k] = patch[k]; });
    var parts = [];
    if (s.detail) parts.push('detail=' + encodeURIComponent(s.detail));
    if (s.verdict) parts.push('verdict=' + encodeURIComponent(s.verdict));
    if (s.cat) parts.push('cat=' + encodeURIComponent(s.cat));
    if (s.watch) parts.push('watch=1');
    if (s.q) parts.push('q=' + encodeURIComponent(s.q));
    if (s.sort && s.sort !== 'rank') parts.push('sort=' + encodeURIComponent(s.sort));
    var next = '#' + parts.join('&');
    if (next !== location.hash) history.replaceState(null, '', next);
    render();
  }

  var SORTS = {
    rank: ['Rank', function (a, b) { return a.rank - b.rank; }],
    implied: ['Implied value', function (a, b) { return b.implied_value_usd - a.implied_value_usd; }],
    tvl: ['TVL', function (a, b) { return b.tvl_usd - a.tvl_usd; }],
    odds: ['Launch odds', function (a, b) { return b.token_odds - a.token_odds; }],
    score: ['Launch score', function (a, b) { return b.launch_score - a.launch_score; }],
    net: ['Net $/hour', function (a, b) { return b.net_per_hour - a.net_per_hour; }],
    change: ['7d change', function (a, b) { return (b.change_7d == null ? -999 : b.change_7d) - (a.change_7d == null ? -999 : a.change_7d); }],
  };

  function filtered(s) {
    var rows = D.rows.filter(function (r) {
      if (s.verdict && r.verdict !== s.verdict) return false;
      if (s.cat && (r.category || 'Uncategorized') !== s.cat) return false;
      if (s.watch && !r.watchlist) return false;
      if (s.q && (r.name + ' ' + r.slug).toLowerCase().indexOf(s.q.toLowerCase()) < 0) return false;
      return true;
    });
    rows.sort(SORTS[s.sort] ? SORTS[s.sort][1] : SORTS.rank[1]);
    return rows;
  }

  function headerHtml() {
    var ig = D.integrity, v = D.validation;
    return '<header class="top"><h1>Token Radar <span class="v6">v6</span></h1>' +
      '<p class="sub">Pre-token protocols ranked by what their launch would be worth if their record stayed as it is. ' +
      'The value model is fitted on the snapshot\u2019s own live tokens by <b>iteratively reweighted least squares</b> (an L1-seeking refit, because the score is mean absolute error) ' +
      'and kept only what survived <b>two held-out tests</b>: walk-forward <b>\u00d7' + v.walk_forward_factor + '</b> and leave-one-out <b>\u00d7' + v.leave_one_out_factor + '</b> over the naive baseline. ' +
      'Launch odds come from a <b>hazard curve</b> blended with each protocol\u2019s cohort rate, so odds fall for protocols that have stayed tokenless for years. ' +
      'Snapshot as of ' + esc(D.as_of) + '; every figure below is computed from it by the program that ships with this page.</p></header>' +
      '<div class="strip">' +
      '<div class="chip"><div class="n">' + ig.total + '</div><div class="l">protocols accounted</div></div>' +
      '<div class="chip"><div class="n">' + ig.ranked + '</div><div class="l">ranked on the board</div></div>' +
      '<div class="chip"><div class="n">' + ig.tokenized + '</div><div class="l">already tokenized</div></div>' +
      '<div class="chip"><div class="n">' + ig.derivative + '</div><div class="l">derivatives set aside</div></div>' +
      '<div class="chip"><div class="n">' + ig.excluded_other + '</div><div class="l">excluded products</div></div>' +
      '<div class="chip amber"><div class="n">' + D.watchlist_size + '</div><div class="l">watchlist, all on board</div></div>' +
      '<div class="chip amber"><div class="n">' + D.verdict_counts.FARM + ' / ' + D.verdict_counts.WATCH + ' / ' + D.verdict_counts.SKIP + '</div><div class="l">farm / watch / skip</div></div>' +
      '</div>';
  }

  function controlsHtml(s) {
    var cats = [];
    D.rows.forEach(function (r) { var c = r.category || 'Uncategorized'; if (cats.indexOf(c) < 0) cats.push(c); });
    cats.sort();
    var opts = '<option value="">All categories</option>' + cats.map(function (c) {
      return '<option value="' + esc(c) + '"' + (s.cat === c ? ' selected' : '') + '>' + esc(c) + '</option>';
    }).join('');
    var vopts = ['', 'FARM', 'WATCH', 'SKIP'].map(function (v) {
      return '<option value="' + v + '"' + (s.verdict === v ? ' selected' : '') + '>' + (v || 'All verdicts') + '</option>';
    }).join('');
    var sopts = Object.keys(SORTS).map(function (k) {
      return '<option value="' + k + '"' + (s.sort === k ? ' selected' : '') + '>Sort: ' + SORTS[k][0] + '</option>';
    }).join('');
    return '<div class="controls">' +
      '<label>Search<input type="search" id="q" value="' + esc(s.q) + '" placeholder="protocol name"></label>' +
      '<label>Category<select id="cat">' + opts + '</select></label>' +
      '<label>Verdict<select id="verdict">' + vopts + '</select></label>' +
      '<label>Order<select id="sort">' + sopts + '</select></label>' +
      '<label class="check"><input type="checkbox" id="watch"' + (s.watch ? ' checked' : '') + '> Watchlist only</label>' +
      '<span class="count" id="count"></span></div>';
  }

  function boardHtml(rows) {
    var head = '<table><thead><tr>' +
      '<th data-sort="rank">#</th><th>Protocol</th>' +
      '<th class="num" data-sort="tvl">TVL</th><th class="num hideS" data-sort="change">7d</th>' +
      '<th class="num" data-sort="implied">Implied value</th><th>Band</th>' +
      '<th class="num" data-sort="odds">Odds 1y</th><th class="num hideS" data-sort="score">Score</th>' +
      '<th class="num" data-sort="net">Net $/h</th><th>Verdict</th></tr></thead><tbody>';
    var body = rows.map(function (r) {
      return '<tr data-slug="' + esc(r.slug) + '">' +
        '<td class="num">' + r.rank + '</td>' +
        '<td><span class="name">' + esc(r.name) + '</span>' + (r.watchlist ? '<span class="wl">watchlist</span>' : '') +
        '<br><span class="cat">' + esc(r.category || 'Uncategorized') + ' \u00b7 ' + r.chains.length + ' chain' + (r.chains.length === 1 ? '' : 's') + '</span></td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td>' +
        '<td class="num hideS">' + chg(r.change_7d) + '</td>' +
        '<td class="num"><b>' + money(r.implied_value_usd) + '</b></td>' +
        '<td><span class="band">' + money(r.implied_value_low_usd) + ' \u2013 ' + money(r.implied_value_high_usd) + '</span></td>' +
        '<td class="num">' + pct(r.token_odds) + '</td>' +
        '<td class="num hideS">' + r.launch_score + '</td>' +
        '<td class="num">' + (r.net_per_hour >= 0 ? '+' : '') + r.net_per_hour.toFixed(2) + '</td>' +
        '<td><span class="verdict ' + r.verdict + '">' + r.verdict + '</span></td></tr>';
    }).join('');
    return head + body + '</tbody></table>';
  }

  function detailHtml(r) {
    var lo = r.implied_value_low_usd, hi = r.implied_value_high_usd, est = r.implied_value_usd;
    var span = Math.max(hi - lo, 1);
    var left = ((lo - lo) / span) * 100, width = 100, estAt = ((est - lo) / span) * 100;
    var terms = r.value_terms.map(function (t) {
      return '<tr><td>' + esc(t.label) + '</td><td class="num">\u00d7' + t.factor.toFixed(4) + '</td></tr>';
    }).join('');
    var steps = (r.farm_steps || []).map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');
    var risks = r.risks.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');
    var hazardLine = r.odds_hazard == null
      ? 'No listing date is recorded, so no hazard can be read; the odds are the cohort rate alone.'
      : 'Hazard half: ' + pct(r.odds_hazard) + ' \u2014 the conditional chance of launching within a year given it is still tokenless at ' +
        (r.age_days == null ? 'its age' : r.age_days + ' days') + ', read off its category\u2019s F curve as [F(a+365) \u2212 F(a)] / [1 \u2212 F(a)]. ' +
        'Cohort half: ' + pct(r.odds_cohort) + ' (category \u00d7 age band \u00d7 TVL band, smoothed toward its parents). The shipped odds are the average of the two.';
    return '<section class="detail" id="detail"><h2>#' + r.rank + ' ' + esc(r.name) + (r.watchlist ? '<span class="wl">watchlist</span>' : '') + '</h2>' +
      '<div class="meta">' + esc(r.category || 'Uncategorized') + ' \u00b7 ' + esc(r.chains.join(', ') || 'no chains recorded') +
      ' \u00b7 listed ' + esc(r.listed_at || 'date not recorded') + (r.age_days == null ? '' : ' (' + r.age_days + ' days tracked)') + ' \u00b7 launch score ' + r.launch_score + '/100</div>' +
      '<p>' + esc(r.thesis) + '</p>' +
      '<div class="grid">' +
      '<div class="card"><div class="k">Implied value</div><div class="v">' + money(est) + '</div>' +
      '<div class="bar"><div class="fill" style="left:' + left + '%;width:' + width + '%"></div><div class="est" style="left:' + estAt + '%"></div></div>' +
      '<div class="d">Band ' + money(lo) + ' \u2013 ' + money(hi) + ' from its category\u2019s own live multiples (25th\u201375th percentile), scaled by this row\u2019s fitted terms. Fitted multiple ' + r.fitted_multiple.toFixed(2) + '\u00d7 on ' + money(r.tvl_usd) + ' TVL.</div></div>' +
      '<div class="card"><div class="k">Launch odds, next 12 months</div><div class="v">' + pct(r.token_odds) + '</div><div class="d">' + hazardLine + '</div></div>' +
      '<div class="card"><div class="k">Farm verdict</div><div class="v"><span class="verdict ' + r.verdict + '">' + r.verdict + '</span> ' + (r.net_per_hour >= 0 ? '+' : '') + r.net_per_hour.toFixed(2) + '/h</div>' +
      '<div class="d">Expected reward ' + money(r.expected_reward_usd) + ' = odds \u00d7 implied value \u00d7 ' + D.farmer_share + ' (the documented farmer share), against ' + money(r.farm_cost_usd) +
      ' out-of-pocket over ' + r.farm_hours + ' active hours. The position itself needs ' + money(r.farm_capital_usd) + ' of capital, reported here and never counted as a cost. FARM at $' + D.farm_min_per_hour + '/h or better, WATCH at break-even or better.</div></div>' +
      '</div>' +
      '<h3>How the fitted value is built</h3><table><tbody>' + terms +
      '<tr><td><b>Fitted multiple (clamped to [0.02, 2])</b></td><td class="num"><b>' + r.fitted_multiple.toFixed(4) + '\u00d7</b></td></tr></tbody></table>' +
      '<h3>Farm plan, costed step by step</h3><ol class="steps">' + steps + '</ol>' +
      '<h3>Risks on this row\u2019s own record</h3><ul class="risks">' + risks + '</ul></section>';
  }

  function methodHtml() {
    var v = D.validation;
    var trials = v.trials.map(function (t) {
      return '<tr><td>' + esc(t.label) + '</td><td class="' + (t.kept ? 'kept' : 'drop') + '">' + (t.kept ? 'KEPT' : 'DROPPED') + '</td>' +
        '<td class="num">' + t.walk_forward_before.toFixed(4) + ' \u2192 ' + t.walk_forward_after.toFixed(4) + '</td>' +
        '<td class="num">' + t.leave_one_out_before.toFixed(4) + ' \u2192 ' + t.leave_one_out_after.toFixed(4) + '</td></tr>';
    }).join('');
    var pipes = D.pipeline_trials.map(function (p) {
      return '<tr><td>' + esc(p.name) + (p.chosen ? ' <b>(shipped)</b>' : '') + '</td><td>' + esc(p.kept) + '</td>' +
        '<td class="num">\u00d7' + p.walk_forward_factor.toFixed(4) + '</td><td class="num">\u00d7' + p.leave_one_out_factor.toFixed(4) + '</td></tr>';
    }).join('');
    var curve = D.hazard_curve.map(function (pt) {
      return '<tr><td class="num">' + pt.age_days + '</td><td class="num">' + pct(pt.f) + '</td></tr>';
    }).join('');
    var cats = D.categories.map(function (c) {
      return '<tr><td>' + esc(c.category) + '</td><td class="num">' + c.live_count + '</td><td class="num">' + c.pre_count + '</td>' +
        '<td class="num">' + c.multiple.toFixed(2) + '\u00d7</td><td class="num">' + pct(c.launch_rate) + '</td></tr>';
    }).join('');
    var live = D.live.map(function (r) {
      return '<tr><td>' + esc(r.name) + '</td><td>' + esc(r.category || 'Uncategorized') + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td><td class="num">' + money(r.mcap_usd) + '</td>' +
        '<td class="num">' + (r.multiple == null ? '—' : r.multiple.toFixed(2) + '\u00d7') + '</td><td class="num">' + chg(r.change_7d) + '</td></tr>';
    }).join('');
    return '<section class="method"><h2>Method and evidence</h2>' +
      '<p>The implied value is TVL \u00d7 a fitted multiple. The fitting set is the snapshot\u2019s own <b>' + v.peers + ' live peers</b> (a recorded market cap, at least $5M of TVL), ' +
      'each voting with its market-cap / TVL clamped to [0.02\u00d7, 2\u00d7]. The naive baseline prices everything at the peers\u2019 global median multiple. ' +
      'Terms are fitted jointly by iteratively reweighted least squares (25 rounds, weights 1 / max(|residual|, 0.04)) on top of a median centre with a fitted intercept; ' +
      'every feature is winsorized to its training range, and curved / interaction coefficients are shrunk \u00d70.6 toward zero. ' +
      'Each candidate term was offered in turn and kept only if it lowered held-out MAE on <b>both</b> tests: walk-forward (fit on the earlier-listed ' + v.walk_forward_train +
      ' peers, score the later ' + v.walk_forward_test + ') and leave-one-out. Errors are mean absolute errors in log space.</p>' +
      '<table><thead><tr><th>Held-out test</th><th class="num">Naive baseline</th><th class="num">Fitted model</th><th class="num">Improvement</th></tr></thead><tbody>' +
      '<tr><td>Walk-forward</td><td class="num">' + v.baseline_walk_forward_mae.toFixed(4) + '</td><td class="num">' + v.model_walk_forward_mae.toFixed(4) + '</td><td class="num">\u00d7' + v.walk_forward_factor + '</td></tr>' +
      '<tr><td>Leave-one-out</td><td class="num">' + v.baseline_leave_one_out_mae.toFixed(4) + '</td><td class="num">' + v.model_leave_one_out_mae.toFixed(4) + '</td><td class="num">\u00d7' + v.leave_one_out_factor + '</td></tr>' +
      '</tbody></table>' +
      '<h3>Every term\u2019s trial, exactly as the selection ran it (MAE before \u2192 after)</h3>' +
      '<table><thead><tr><th>Term</th><th>Outcome</th><th class="num">Walk-forward</th><th class="num">Leave-one-out</th></tr></thead><tbody>' + trials + '</tbody></table>' +
      '<p class="note">The last trial is the noise control: a deterministic hash of the slug, in [0, 1), carrying no information about any protocol. ' +
      'It went through the identical two-test trial and was rejected \u2014 the filter that kept size and its curve also throws out pure noise, which is the evidence the filter works. ' +
      'Terms kept: <b>' + (v.kept_terms.join(', ') || 'none') + '</b>. What did not survive is not in the price.</p>' +
      '<h3>Fitting pipelines tried in development, same two tests, same peers</h3>' +
      '<table><thead><tr><th>Pipeline</th><th>Kept terms</th><th class="num">Walk-forward</th><th class="num">Leave-one-out</th></tr></thead><tbody>' + pipes + '</tbody></table>' +
      '<p class="note">The shipped pipeline was picked by the best worst-test margin, not the best single test.</p>' +
      '<h3>Launch odds: the hazard method</h3>' +
      '<p>F(a) is the share of protocols that record a token by age a, estimated from this snapshot\u2019s cross-section in age bands, smoothed, and forced non-decreasing; ' +
      'category curves shrink toward the global curve below. A tokenless protocol aged a gets the one-year hazard [F(a+365) \u2212 F(a)] / [1 \u2212 F(a)] under its category\u2019s curve, ' +
      'averaged with its category \u00d7 age band \u00d7 TVL band cohort rate (each level smoothed toward its parent), and clamped to [1%, 95%]. ' +
      'Because F flattens at high ages, the hazard starves: a protocol tokenless for six years is priced as less likely to launch next year than a two-year-old one. ' +
      'Honest limit: reading a cross-section as a lifetime assumes stationarity \u2014 that today\u2019s old protocols show what today\u2019s young ones will become. One snapshot cannot prove that; it is stated here rather than hidden.</p>' +
      '<table><thead><tr><th class="num">Age (days)</th><th class="num">F(a): share tokenized by this age</th></tr></thead><tbody>' + curve + '</tbody></table>' +
      '<h3>Category statistics the model reads</h3>' +
      '<table><thead><tr><th>Category</th><th class="num">Live</th><th class="num">Pre-token</th><th class="num">Shrunk multiple</th><th class="num">Launch rate</th></tr></thead><tbody>' + cats + '</tbody></table>' +
      '<h3>Live peers: the market\u2019s own prices (top ' + D.live.length + ' by market cap)</h3>' +
      '<table><thead><tr><th>Protocol</th><th>Category</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">Multiple</th><th class="num">7d</th></tr></thead><tbody>' + live + '</tbody></table>' +
      '<p class="note">What the model cannot see: a snapshot carries TVL, categories, chains and dates \u2014 not a team\u2019s intent, an unrecorded points program, an announced launch, unlocks or revenue. ' +
      'Where the snapshot is silent, the row says so instead of inventing a number.</p></section>';
  }

  function render() {
    var s = state();
    var rows = filtered(s);
    var sel = null;
    if (s.detail) {
      for (var i = 0; i < D.rows.length; i++) if (D.rows[i].slug === s.detail) sel = D.rows[i];
    }
    main.innerHTML = headerHtml() + controlsHtml(s) + boardHtml(rows) + (sel ? detailHtml(sel) : '') + methodHtml() +
      '<footer>Token Radar v6 \u00b7 model ' + esc(D.model_version) + ' \u00b7 snapshot as of ' + esc(D.as_of) + ' \u00b7 ' +
      D.protocols_scanned + ' protocols scanned, ' + D.pre_token_total + ' recording no token, ' + D.board_size + ' ranked. ' +
      'Implied values are this entry\u2019s own claim from the snapshot\u2019s figures, not a prediction that a token will be issued.</footer>';
    main.setAttribute('aria-busy', 'false');
    var count = document.getElementById('count');
    if (count) count.textContent = rows.length + ' of ' + D.rows.length + ' rows';
    var q = document.getElementById('q');
    if (q) q.addEventListener('input', function () { setHash({ q: q.value }); var nq = document.getElementById('q'); if (nq) { nq.focus(); nq.setSelectionRange(nq.value.length, nq.value.length); } });
    var cat = document.getElementById('cat');
    if (cat) cat.addEventListener('change', function () { setHash({ cat: cat.value }); });
    var ver = document.getElementById('verdict');
    if (ver) ver.addEventListener('change', function () { setHash({ verdict: ver.value }); });
    var sor = document.getElementById('sort');
    if (sor) sor.addEventListener('change', function () { setHash({ sort: sor.value }); });
    var wat = document.getElementById('watch');
    if (wat) wat.addEventListener('change', function () { setHash({ watch: wat.checked ? '1' : '' }); });
    Array.prototype.forEach.call(main.querySelectorAll('th[data-sort]'), function (th) {
      th.addEventListener('click', function () { setHash({ sort: th.getAttribute('data-sort') }); });
    });
    Array.prototype.forEach.call(main.querySelectorAll('tbody tr[data-slug]'), function (tr) {
      if (sel && tr.getAttribute('data-slug') === sel.slug) tr.className = 'sel';
      tr.addEventListener('click', function () {
        setHash({ detail: tr.getAttribute('data-slug') });
        var d = document.getElementById('detail');
        if (d) d.scrollIntoView({ block: 'start' });
      });
    });
    if (sel && firstRender) {
      var d2 = document.getElementById('detail');
      if (d2) d2.scrollIntoView({ block: 'start' });
    }
    firstRender = false;
  }
  var firstRender = true;
  window.addEventListener('hashchange', render);
  render();
})();
