// Token Radar v6 — entry point (Node 22, standard library only, no network).
//
// Reads the sealed snapshot (--input <file|dir>, default /input), accounts
// for all of its protocols, fits the value model on the snapshot's live
// tokens and validates it on two held-out tests (lib/model.ts), ranks the
// full eligible class of pre-token protocols, and writes:
//   /output/board.json   the ranked board
//   /output/data.js      the dashboard's dataset, from the same run
//   /output/dashboard/   a copy of this repository's dashboard/
//   /output/screenshots/ a copy of this repository's screenshots/
//   /output/dossier.json written LAST, with buildDossier from the vendored
//                        make.fun library, so the scorer's rebuild matches.
// Self-checks run before anything is written: a board the gate refuses, or
// integrity counts that do not sum to the snapshot total, exit non-zero.
//
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar v6: no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);

const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar v6: the model wrote a board the gate refuses: ${issue}\n`);
  process.exit(1);
}
const ig = radar.integrity;
if (ig.ranked !== board.length || ig.ranked + ig.tokenized + ig.derivative + ig.excluded_other !== ig.total) {
  process.stderr.write(`token radar v6: the integrity accounting does not sum: ${JSON.stringify(ig)} against ${board.length} board rows\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

const dashFiles = copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`token radar v6: screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token radar v6: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`);
    process.exit(1);
  }
}

// The dossier is written last: the scorer rebuilds it from this /output and compares bytes.
writeFileSync(join(out, 'dossier.json'), buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: { max_files: 400, max_bytes: 4_194_304 } }));

const top = board[0]!;
const val = radar.validation;
const noiseTrial = val.trials.find((t) => t.term === 'noise');
const dashBytes = dashFiles.reduce((sum, name) => sum + statSync(join(here, 'dashboard', name)).size, 0);
process.stdout.write(
  `token radar v6: noise control trial: walk-forward ${noiseTrial ? `${noiseTrial.walk_forward_before} -> ${noiseTrial.walk_forward_after}` : 'n/a'}, leave-one-out ${noiseTrial ? `${noiseTrial.leave_one_out_before} -> ${noiseTrial.leave_one_out_after}` : 'n/a'} — kept: ${noiseTrial ? noiseTrial.kept : 'n/a'} (a kept noise term would indict the filter)\n` +
    `token radar v6: dashboard source ${dashBytes} bytes across the dashboard directory (dossier text cap ${TEXT_MAX_BYTES})\n`,
);
process.stdout.write(
  `token radar v6: ${ig.total} protocols accounted for: ${ig.ranked} ranked, ${ig.tokenized} already tokenized, ${ig.derivative} derivatives, ${ig.excluded_other} excluded as products of other assets\n` +
    `token radar v6: value model on ${val.peers} live peers: walk-forward x${val.walk_forward_factor} and leave-one-out x${val.leave_one_out_factor} over the naive baseline; terms kept: ${val.kept_terms.join(', ') || 'none'}\n` +
    `token radar v6: verdicts: ${radar.verdict_counts.FARM} FARM, ${radar.verdict_counts.WATCH} WATCH, ${radar.verdict_counts.SKIP} SKIP; top of the board: ${top.name} (implied ${top.implied_value_usd}, odds ${top.token_odds}, net ${top.net_per_hour}/h, ${top.verdict})\n` +
    `token radar v6: wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'dashboard')} and ${join(out, 'screenshots')} (${shots.length} images) and ${join(out, 'dossier.json')}\n`,
);
