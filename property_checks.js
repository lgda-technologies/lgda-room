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
eval(extractFn("movementReport")); // cohortAggregate calls it; must exist before Bug 13 runs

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

// Bug 15: state latch (Cinnabar diligence, Dec 2026). No live read is an
// explicit "no live read" state, never a silent fallback to "steady".
// The latch is reversible, clears after 4 failed ticks, and latch losses
// are logged separately from picks. Acceptance: latch-loss-at-track-end.
const TRACKS = { midnight: { title: "Midnight" }, "the-southside": { title: "The Southside" }, noir: { title: "Noir" } };
const CATALOG_EVIDENCE = { "the-southside": 500, noir: 300, midnight: 140.5 };
const LATCH_CLEAR_TICKS = 4;
function rankedLearning() { return []; }

eval(extractFn("newLatch"));
eval(extractFn("firstTickSignalGate"));
eval(extractFn("latchStep"));
eval(extractFn("logPick"));
eval(extractFn("adaptivePick"));

// Static invariants: no silent fallback, latch-clear constant is 4.
assert.ok(html.includes("no live read"), "explicit no-live-read state present");
assert.ok(!html.includes('S.autonomicState || "steady"'), "no silent fallback to steady in adaptivePick");
assert.ok(html.includes("LATCH_CLEAR_TICKS = 4"), "latch clears after 4 failed ticks");
assert.ok(html.includes("provisional"), "provisional label until pulse lock");

// 1. No live read: explicit state, neutral pick, no state claimed.
S.stateLatch = newLatch(0); S.pickLog = []; S.latchLog = []; S.adaptiveLog = [];
S.face = true; S.consistent = true; S.hr = 60;
let p = adaptivePick("midnight");
assert.strictEqual(p.state, "no live read");
assert.strictEqual(p.neutral, true);
assert.strictEqual(p.latched, false);
assert.ok(TRACKS[p.id], "neutral pick is a real track");
assert.ok(p.reason.includes("No live read"), "neutral pick says so plainly");
assert.ok(!/State read as/.test(p.reason), "neutral pick claims no state");

// 2. Latched pick claims the latched state.
let latch = newLatch(0); let llog = [];
latchStep(latch, "settling", 0, llog);
assert.strictEqual(latch.locked, true);
assert.strictEqual(latch.state, "settling");
assert.strictEqual(llog[0].type, "acquired");
S.stateLatch = latch;
p = adaptivePick(null);
assert.strictEqual(p.state, "settling");
assert.strictEqual(p.latched, true);
assert.strictEqual(p.neutral, false);
assert.ok(p.reason.includes("settling") && p.reason.includes("latch locked"));

// 3. First-tick signal gate: no state latched from a warm-up tick.
S.face = false; S.consistent = true; S.hr = 60;
assert.strictEqual(firstTickSignalGate(), false, "no face, no latch");
S.face = true; S.consistent = false;
assert.strictEqual(firstTickSignalGate(), false, "disagreeing readings, no latch");
S.consistent = true; S.hr = null;
assert.strictEqual(firstTickSignalGate(), false, "no heart rate, no latch");
S.hr = 60;
assert.strictEqual(firstTickSignalGate(), true);

// 4. Reversible: fewer than 4 failed ticks hold the latch, no loss.
latch = newLatch(0); llog = [];
latchStep(latch, "steady", 0, llog);
for (let t = 1; t <= 3; t++) latchStep(latch, null, t * 500, llog);
assert.strictEqual(latch.locked, true, "3 failed ticks hold the latch");
assert.strictEqual(latch.losses, 0);
latchStep(latch, "steady", 2000, llog);
assert.strictEqual(latch.locked, true, "returning read keeps the latch");
assert.strictEqual(latch.losses, 0);
assert.ok(!llog.some(e => e.type === "released"), "no release event");

// 5. Latch clears after exactly 4 failed ticks.
latch = newLatch(0); llog = [];
latchStep(latch, "steady", 0, llog);
for (let t = 1; t <= 4; t++) latchStep(latch, null, t * 500, llog);
assert.strictEqual(latch.locked, false, "4th failed tick releases the latch");
assert.strictEqual(latch.losses, 1);
assert.strictEqual(llog[llog.length - 1].type, "released");
assert.ok(llog[llog.length - 1].reason.includes("4 failed ticks"));
// Re-acquire after release: a new event, losses unchanged.
latchStep(latch, "activated", 3000, llog);
assert.strictEqual(latch.locked, true);
assert.strictEqual(latch.state, "activated");
assert.strictEqual(latch.losses, 1);
assert.strictEqual(llog[llog.length - 1].type, "re-acquired");

// 6. Movement report splits neutral picks locked vs unlatched.
let mv = movementReport(latch, [
  { latched: true, neutral: false }, { latched: false, neutral: true }, { latched: true, neutral: true }
], 3000);
assert.strictEqual(mv.picks_total, 3);
assert.strictEqual(mv.picks_latched, 2);
assert.strictEqual(mv.picks_unlatched, 1);
assert.strictEqual(mv.neutral_picks_latched, 1);
assert.strictEqual(mv.neutral_picks_unlatched, 1);

// 7. ACCEPTANCE — latch-loss-at-track-end (Cinnabar): latch locked, read
// lost for 4 ticks, track ends, the pick is neutral and tagged unlatched.
S.pickLog = []; S.latchLog = []; S.adaptiveLog = [];
latch = newLatch(0); S.stateLatch = latch;
latchStep(latch, "steady", 0, S.latchLog);
for (let t = 1; t <= 4; t++) latchStep(latch, null, t * 500, S.latchLog);
assert.strictEqual(latch.locked, false, "latch released before track end");
assert.strictEqual(latch.losses, 1);
p = adaptivePick("midnight");
assert.strictEqual(p.state, "no live read", "track-end pick after latch loss is no-live-read");
assert.strictEqual(p.neutral, true);
const rec = logPick(p, "track-end");
assert.strictEqual(rec.trigger, "track-end");
assert.strictEqual(rec.neutral, true);
assert.strictEqual(rec.latched, false);
assert.strictEqual(S.pickLog.length, 1);
assert.ok(S.latchLog.some(e => e.type === "released"), "latch loss logged separately from the pick");
assert.ok(S.adaptiveLog[0].includes("latch released") && S.adaptiveLog[0].includes("neutral pick"), "summary line carries the latch tag");
mv = movementReport(latch, S.pickLog, 2000);
assert.strictEqual(mv.latch_losses, 1);
assert.strictEqual(mv.neutral_picks_unlatched, 1);
assert.strictEqual(mv.picks_total, 1);
assert.strictEqual(mv.unlatched_seconds, 0, "unlatched time starts at the loss");
mv = movementReport(latch, S.pickLog, 7000);
assert.strictEqual(mv.unlatched_seconds, 5, "5 s unlatched by t=7000");

// Bug 14: cohort mode static invariants — consent gate, History off,
// receipt_kind "cohort" (never "play") in the cohort submission.
assert.ok(html.includes("cohortConsented()"), "consent gate present");
assert.ok(html.includes("Cohort consent is required before starting"), "start blocked without consent");
assert.ok(html.includes("History saving is off in cohort mode"), "history off in cohort mode");
assert.ok(html.includes('receipt_kind: "cohort"'), "cohort receipt kind");
assert.ok(!html.includes('receipt_kind: "play"'), "cohort path must not submit play receipts");

console.log("room property checks: all passed");
