// Property checks for LGDA room bugs. Run: node property_checks.js
// Stdlib only. Extracts phaseStats/cohortQuality/cohortAggregate from
// index.html and checks them over generated boundary cases.
const fs = require("fs");
const assert = require("assert");

const html = fs.readFileSync(__dirname + "/index.html", "utf8");

function extractFn(name) {
  const start = html.indexOf("function " + name + "(");
  assert(start >= 0, "missing function " + name);
  let depth = 0, i = html.indexOf("{", start);
  for (let j = i; j < html.length; j++) {
    if (html[j] === "{") depth++;
    if (html[j] === "}") { depth--; if (depth === 0) return html.slice(start, j + 1); }
  }
  throw new Error("unterminated " + name);
}

// Stubs the extracted functions close over.
let S = { log: [], beats: [], cleanCount: { baseline: 0, music: 0 }, baselineStats: null, musicStats: null, cohortReceipt: null };
let selectedTrack = "midnight";
function trackTitle() { return "Midnight"; }
function rmssd(ms) {
  if (!ms || ms.length < 2) return null;
  let s = 0;
  for (let i = 1; i < ms.length; i++) s += Math.pow(ms[i] - ms[i - 1], 2);
  return Math.round(Math.sqrt(s / (ms.length - 1)) * 10) / 10;
}

eval(extractFn("phaseStats"));
eval(extractFn("cohortQuality"));
eval(extractFn("cohortAggregate"));

function makePhase(cleanSeconds, beats, diff) {
  S.log = [];
  S.beats = [];
  for (let i = 0; i < cleanSeconds; i++)
    S.log.push({ phase: "baseline", clean: true, hr_bpm: 60, hr_diff_bpm: diff, quality: 90 });
  for (let i = 0; i < beats; i++)
    S.beats.push({ phase: "baseline", ms: 800 + (i % 5) * 10, artifact: false, repaired: false });
  return phaseStats("baseline");
}

// Bug 12: pass iff clean>=55 AND beats>=40 AND agreement<=10; failed
// phases withhold numbers (null), never report them as results.
for (const clean of [0, 54, 55, 56, 120])
  for (const beats of [0, 39, 40, 41, 90])
    for (const diff of [0, 9.9, 10, 10.1, 25]) {
      const st = makePhase(clean, beats, diff);
      const expect = clean >= 55 && beats >= 40 && diff <= 10;
      assert.strictEqual(st.pass, expect, `gate ${clean}/${beats}/${diff}`);
      if (!expect) {
        assert.strictEqual(st.meanHr, null);
        assert.strictEqual(st.rmssd, null);
        assert.ok(st.failReason, "withheld reading must carry a reason");
      } else {
        assert.ok(st.rmssd !== null && st.meanHr !== null);
      }
    }

// Bug 13: aggregate export carries complete quality fields, mapped
// correctly (usable_beats from beats, fail_reason from failReason).
let seed = 42;
function rnd(n) { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; }
const QKEYS = ["clean_seconds", "total_seconds", "usable_beats", "beats_rejected",
  "beats_repaired", "mean_quality", "peak_vs_fft_mean_diff_bpm",
  "consistent_fraction", "hr_drift_bpm", "unstable", "pass", "fail_reason"];
for (let t = 0; t < 50; t++) {
  const mk = () => ({
    checks: {
      clean_seconds: rnd(90), total_seconds: rnd(120), beats: rnd(80),
      beats_rejected: rnd(10), beats_repaired: rnd(5), mean_quality: rnd(100),
      peak_vs_fft_mean_diff_bpm: rnd(20), consistent_fraction: 0.9,
      hr_drift_bpm: rnd(15), unstable: rnd(2) === 1
    },
    pass: rnd(2) === 1, failReason: "reason-" + t, rmssd: 50, meanHr: 60
  });
  S.baselineStats = mk(); S.musicStats = mk();
  const agg = cohortAggregate();
  assert.deepStrictEqual(agg.quality_gate, { clean_seconds_min: 55, usable_beats_min: 40, agreement_max_bpm: 10 });
  for (const [key, st] of [["baseline_quality", S.baselineStats], ["music_quality", S.musicStats]]) {
    assert.deepStrictEqual(Object.keys(agg[key]).sort(), QKEYS.slice().sort(), key);
    assert.strictEqual(agg[key].usable_beats, st.checks.beats);
    assert.strictEqual(agg[key].fail_reason, st.failReason);
    assert.strictEqual(agg[key].clean_seconds, st.checks.clean_seconds);
    assert.strictEqual(agg[key].pass, st.pass);
  }
}

// Bug 14: cohort mode static invariants — consent gate, History off,
// receipt_kind "cohort" (never "play") in the cohort submission.
assert.ok(html.includes("cohortConsented()"), "consent gate present");
assert.ok(html.includes("Cohort consent is required before starting"), "start blocked without consent");
assert.ok(html.includes("History saving is off in cohort mode"), "history off in cohort mode");
assert.ok(html.includes('receipt_kind: "cohort"'), "cohort receipt kind");
assert.ok(!html.includes('receipt_kind: "play"'), "cohort path must not submit play receipts");

console.log("room property checks: all passed");
