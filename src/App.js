import React, { useState, useEffect, useRef } from 'react';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = 'https://xxtomnbvinxuvnrrqnqb.supabase.co';
const supabaseKey = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inh4dG9tbmJ2aW54dXZucnJxbnFiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzAyMTk5MTksImV4cCI6MjA4NTc5NTkxOX0.Ty-KRgr9JsYr7ZEZtvm7lB2TxcdWeW1CCsJQdWyFND8';
const supabase = createClient(supabaseUrl, supabaseKey);

// Last-good snapshot of the whole dataset, kept in the browser so the app can
// paint instantly from cache while it refreshes in the background. This is what
// keeps a slow or degraded Supabase backend from looking like a total outage:
// the record board / wall TV shows the last known data immediately instead of a
// blank "Loading..." screen for minutes. Wrapped in try/catch because storage
// can be unavailable or over quota.
const CACHE_KEY = 'ws_data_cache_v2';
const readCache = () => { try { const s = localStorage.getItem(CACHE_KEY); return s ? JSON.parse(s) : null; } catch { return null; } };
const writeCache = (obj) => { try { localStorage.setItem(CACHE_KEY, JSON.stringify(obj)); } catch {} };

/* ===================== HELPERS ===================== */
const formatFeetInches = (totalInches) => {
  if (totalInches === null || totalInches === undefined || isNaN(totalInches)) return '-';
  const ft = Math.floor(totalInches / 12);
  // Keep one decimal so a half-inch jump (e.g. 6'4.5") is never rounded UP to
  // the next inch (6'5"). Whole numbers still print clean ("6'4"").
  let inches = Math.round((totalInches % 12) * 10) / 10;
  if (inches >= 12) return `${ft + 1}'0"`;
  const inchStr = Number.isInteger(inches) ? String(inches) : inches.toFixed(1);
  return `${ft}'${inchStr}"`;
};
const preventScrollChange = (e) => { e.target.blur(); };
const calculateAge = (birthday) => {
  if (!birthday) return null;
  const today = new Date();
  const birth = new Date(String(birthday).slice(0, 10) + 'T00:00:00');
  let age = today.getFullYear() - birth.getFullYear();
  const m = today.getMonth() - birth.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) age--;
  return age;
};
const formatRowTime = (totalSeconds) => {
  if (!totalSeconds) return '-';
  const s = parseFloat(totalSeconds);
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${sec < 10 ? '0' : ''}${sec.toFixed(1)}`;
};
const formatTestValueByDef = (testDef, value) => {
  if (value === null || value === undefined) return '-';
  const v = parseFloat(value);
  if (isNaN(v)) return '-';
  if (!testDef) return String(v);
  if (testDef.feet_inches) return formatFeetInches(v);
  if (testDef.row_time) return formatRowTime(v);
  const fmt = testDef.record_board_format;
  if (fmt === 'fixed2' || testDef.unit === 'sec' || testDef.unit === 'ratio') return v.toFixed(2);
  if (fmt === 'fixed1' || testDef.display_unit === 'MPH') return v.toFixed(1);
  if (testDef.unit === 'inches') return String(Math.round(v * 10) / 10);
  if (testDef.unit === '%') return String(v);
  return String(Math.round(v));
};
const formatResultWithUnit = (testDef, value) => {
  if (!testDef) return String(value);
  const formatted = formatTestValueByDef(testDef, value);
  if (testDef.feet_inches || testDef.row_time) return formatted;
  const unit = testDef.display_unit || testDef.unit;
  return formatted + (unit ? ' ' + unit : '');
};
const formatWithRaw = (testDef, convertedValue, rawValue) => {
  const main = formatResultWithUnit(testDef, convertedValue);
  if (!testDef || !testDef.convert_formula) return main;
  const raw = parseFloat(rawValue);
  if (isNaN(raw)) return main;
  return main + ' (' + raw.toFixed(2) + 's)';
};
const applyConversion = (testDef, rawValue) => {
  if (!testDef || !testDef.convert_formula) return rawValue;
  try {
    const v = parseFloat(rawValue);
    const fn = new Function('v', 'return ' + testDef.convert_formula);
    return parseFloat(fn(v).toFixed(4));
  } catch { return rawValue; }
};

/* ===================== ESTIMATED 1RM ENGINE ===================== */
// Epley for grinding strength lifts. Olympic lifts never get an estimate.
const ORM_OLYMPIC = ['snatch', 'clean', 'jerk'];
const ORM_MAX_REPS = 10;
const round5 = (x) => Math.round(x / 5) * 5;
const epley = (weight, reps) => weight * (1 + reps / 30);
const isOlympicLift = (name) => { const n = String(name || '').toLowerCase(); return ORM_OLYMPIC.some(l => n.includes(l)); };

// Returns { ok, estimated, oneRepMax (rounded for board / null), rawOneRepMax, reps, postable, message, confidence }
const estimateOneRepMax = ({ liftName, weight, reps }) => {
  const w = Number(weight); const r = Math.round(Number(reps));
  if (!Number.isFinite(w) || w <= 0) return { ok: false, message: 'Enter a valid weight.' };
  if (!Number.isFinite(r) || r < 1) return { ok: false, message: 'Enter reps of 1 or more.' };
  if (isOlympicLift(liftName)) {
    if (r === 1) return { ok: true, estimated: false, oneRepMax: w, rawOneRepMax: w, reps: 1, postable: true, message: 'Olympic lift — logged as a tested single.' };
    return { ok: true, estimated: false, oneRepMax: null, reps: r, postable: false, message: 'Olympic lift — rep-max estimates don’t apply. Log a tested single (1 rep) instead.' };
  }
  if (r === 1) return { ok: true, estimated: false, oneRepMax: w, rawOneRepMax: w, reps: 1, postable: true, message: 'Tested single.' };
  if (r > ORM_MAX_REPS) return { ok: true, estimated: false, oneRepMax: null, reps: r, postable: false, message: 'Over 10 reps is a volume set, not a max estimate — nothing posted to the board.' };
  const raw = epley(w, r);
  return { ok: true, estimated: true, oneRepMax: round5(raw), rawOneRepMax: Math.round(raw), reps: r, postable: true, confidence: r <= 5 ? 'high' : 'moderate', message: r <= 5 ? 'Heavy set — high-confidence estimate.' : 'Moderate rep set — good estimate.' };
};

// True for grinding strength lifts where a rep-max estimate is valid (not
// Olympic lifts, which are technique/speed-limited).
const isEstimableStrength = (t) => !!t && t.category === 'strength' && t.unit !== 'reps' && !isOlympicLift(t.name);

/* ===================== MULTI-REP (RSA SHUTTLE) HELPERS ===================== */
const isMultiRepTest = (testDef) => {
  if (!testDef) return false;
  if (testDef.multi_rep === true) return true;
  if (testDef.id === 'rsa_shuttle') return true;
  return false;
};
const getMultiRepCount = (testDef) => {
  if (!testDef) return 0;
  if (testDef.rep_count) return parseInt(testDef.rep_count);
  if (testDef.id === 'rsa_shuttle') return 6;
  return 0;
};
const computeRsaStats = (reps) => {
  const nums = reps.map(r => parseFloat(r)).filter(v => !isNaN(v) && v > 0);
  if (nums.length === 0) return null;
  const best = Math.min(...nums);
  const avg = nums.reduce((s, v) => s + v, 0) / nums.length;
  const drop = best > 0 ? ((avg - best) / best) * 100 : 0;
  return { best: parseFloat(best.toFixed(3)), avg: parseFloat(avg.toFixed(3)), drop: parseFloat(drop.toFixed(2)) };
};
const dropOffColor = (pct) => {
  if (pct === null || pct === undefined || isNaN(pct)) return '#888';
  if (pct < 5) return '#00ff88';
  if (pct < 10) return '#FFA500';
  return '#ff6666';
};

/* ===================== ATHLETE SCORE (TSA) ===================== */
const TSA_TEST_IDS = [
  { id: 'vertical_jump', label: 'Vertical Jump', direction: 'higher', unit: 'in' },
  { id: 'clean', label: 'Clean', direction: 'higher', unit: 'lbs' },
  { id: '_best_squat', label: 'Best Squat', direction: 'higher', unit: 'lbs', rollupIds: ['back_squat', 'front_squat'] },
  { id: '5_10_fly', label: '5-10 Fly', direction: 'lower', unit: 'sec' },
  { id: 'max_velocity', label: 'Max Velocity', direction: 'higher', unit: 'MPH' },
  { id: '5_0_5', label: '5-0-5', direction: 'lower', unit: 'sec' },
  { id: 'rsi', label: 'RSI', direction: 'higher', unit: '' },
];
const normalCDF = (z) => {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp(-z * z / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.7814779 + t * (-1.8212560 + t * 1.3302744))));
  const cdf = z > 0 ? 1 - p : p;
  return Math.max(1, Math.min(99, Math.round(cdf * 100)));
};
const scoreLabel = (score) => {
  if (score >= 90) return { label: 'Elite', color: '#ffd700' };
  if (score >= 75) return { label: 'Above Average', color: '#00ff88' };
  if (score >= 40) return { label: 'Average', color: '#00d4ff' };
  if (score >= 20) return { label: 'Below Average', color: '#FFA500' };
  return { label: 'Developing', color: '#ff6666' };
};
const calculateAthleteScore = (athleteId, allAthletes, allResults) => {
  const youthAthletes = allAthletes.filter(a => (a.type || 'athlete') === 'athlete');
  const getBest = (aId, t) => {
    const ids = t.rollupIds || [t.id];
    const vals = allResults.filter(r => r.athlete_id === aId && ids.includes(r.test_id)).map(r => parseFloat(r.converted_value)).filter(v => !isNaN(v));
    if (vals.length === 0) return null;
    return t.direction === 'higher' ? Math.max(...vals) : Math.min(...vals);
  };
  const popStats = {};
  TSA_TEST_IDS.forEach(t => {
    const vals = [];
    youthAthletes.forEach(a => { const best = getBest(a.id, t); if (best !== null) vals.push(best); });
    if (vals.length < 5) { popStats[t.id] = null; return; }
    const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
    const sd = Math.sqrt(vals.reduce((s, v) => s + Math.pow(v - mean, 2), 0) / vals.length) || 1;
    popStats[t.id] = { mean, sd, n: vals.length };
  });
  const zScores = []; const breakdown = [];
  TSA_TEST_IDS.forEach(t => {
    if (!popStats[t.id]) return;
    const best = getBest(athleteId, t);
    if (best === null) return;
    const { mean, sd } = popStats[t.id];
    const z = t.direction === 'lower' ? (mean - best) / sd : (best - mean) / sd;
    const tScore = normalCDF(z);
    zScores.push(z);
    breakdown.push({ testId: t.id, label: t.label, unit: t.unit, z, tScore, best, n: popStats[t.id].n });
  });
  if (zScores.length === 0) return null;
  const avgZ = zScores.reduce((s, v) => s + v, 0) / zScores.length;
  const overall = normalCDF(avgZ);
  return { score: overall, testsUsed: zScores.length, totalTests: TSA_TEST_IDS.length, breakdown, avgZ };
};

/* ===================== ADULT PROGRAM OF THE MONTH =====================
   Each entry drives the Adult Program page — warm-up, movement block, and the
   Challenge of the Month leaderboard. `monthKey` is `YYYY-MM` and the page
   auto-swaps to the matching entry on the 1st of that month. Add a new entry
   here whenever the next month's programming is ready. Keep an entry (even
   empty) for every month so the display never falls back to the placeholder. */
const ADULT_PROGRAM_MONTHS = [
  {
    monthKey: '2026-07',
    label: 'July 2026',
    warmup: [
      { name: "3' Run / Bike / Row / Sled", detail: 'Get the heart rate up' },
      { name: '90/90 Hip Shift', detail: 'With hip lift · 10 each' },
      { name: 'Half-Kneeling Hip Rocks', detail: 'Forward + lateral · 10 each' },
      { name: 'Iso Lunge', detail: '30 sec each side' },
      { name: 'Halos', detail: '5 each way' },
      { name: 'Prying Goblet Squat', detail: '3 sec hold in the bottom' },
    ],
    movement: {
      rounds: '2–3 rounds',
      blocks: [
        { label: 'A', exercises: [
          { name: '5-0-5 Drill', detail: '4 reps · 2 each direction' },
        ]},
        { label: 'B', exercises: [
          { name: 'Single-Leg Box Jumps', detail: '5 each side · 2 rounds' },
          { name: 'Broad Jump', detail: '2 each · 2 rounds' },
        ]},
      ],
    },
    challenge: {
      testId: 'broad_jump',
    },
  },
];

/* ===================== SEARCH PICKER ===================== */
function AthleteSearchPicker({ athletes, value, onChange, excludeIds = [], placeholder = 'Search athlete...', filterType = null, rapidAdd = false }) {
  const [search, setSearch] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(0);
  const ref = React.useRef(null);
  const inputRef = React.useRef(null);
  const selectedAthlete = athletes.find(a => a.id === value);
  const filtered = athletes
    .filter(a => (a.status === 'Active' || a.status === 'active') && !excludeIds.includes(a.id))
    .filter(a => !filterType || (a.type || 'athlete') === filterType)
    .filter(a => !search || `${a.first_name} ${a.last_name}`.toLowerCase().includes(search.toLowerCase()));
  useEffect(() => { const h = (e) => { if (ref.current && !ref.current.contains(e.target)) setIsOpen(false); }; document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h); }, []);
  // rapidAdd: after picking a kid, clear the text but KEEP the box open + focused
  // so you can immediately type the next name — no re-tapping, no screen jump.
  const handleSelect = (athlete) => {
    onChange(athlete.id); setSearch(''); setHighlightIndex(0);
    if (rapidAdd) {
      setIsOpen(true);
      // Focus synchronously inside the tap gesture so iOS keeps the keyboard up.
      if (inputRef.current) inputRef.current.focus();
    } else { setIsOpen(false); }
  };
  const handleKeyDown = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setHighlightIndex(i => Math.min(i + 1, filtered.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHighlightIndex(i => Math.max(i - 1, 0)); }
    else if (e.key === 'Enter' && filtered[highlightIndex]) { e.preventDefault(); handleSelect(filtered[highlightIndex]); }
    else if (e.key === 'Escape') { setIsOpen(false); }
  };
  return (
    <div ref={ref} style={{ position: 'relative', flex: '2 1 200px' }}>
      {value && !isOpen ? (
        <div onClick={() => { setIsOpen(true); setSearch(''); }} style={{ padding: '12px 16px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 8, color: '#fff', fontSize: 16, cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center', minHeight: 48 }}>
          <span>{selectedAthlete ? `${selectedAthlete.first_name} ${selectedAthlete.last_name}` : ''}</span>
          <span onClick={(e) => { e.stopPropagation(); onChange(null); }} style={{ color: '#888', cursor: 'pointer', fontSize: 18 }}>×</span>
        </div>
      ) : (
        <input ref={inputRef} type="text" value={search} placeholder={placeholder} onChange={(e) => { setSearch(e.target.value); setHighlightIndex(0); setIsOpen(true); }} onFocus={() => setIsOpen(true)} onKeyDown={handleKeyDown} style={{ width: '100%', padding: '12px 16px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(0,212,255,0.5)', borderRadius: 8, color: '#fff', fontSize: 16, minHeight: 48 }} />
      )}
      {isOpen && (!rapidAdd || search.trim().length > 0) && (
        <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, maxHeight: 250, overflowY: 'auto', background: '#1a2744', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 8, marginTop: 4, zIndex: 1000, boxShadow: '0 10px 40px rgba(0,0,0,0.5)' }}>
          {filtered.slice(0, 30).map((a, i) => (
            <div key={a.id} onClick={() => handleSelect(a)} onMouseEnter={() => setHighlightIndex(i)} style={{ padding: '10px 16px', cursor: 'pointer', background: i === highlightIndex ? 'rgba(0,212,255,0.2)' : 'transparent', color: '#fff', fontSize: 14, borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
              {a.first_name} {a.last_name}
              {a.birthday && <span style={{ color: '#888', fontSize: 12 }}> • {calculateAge(a.birthday)} yrs</span>}
              {(a.type === 'adult') && <span style={{ marginLeft: 6, fontSize: 11, background: 'rgba(255,165,0,0.2)', color: '#FFA500', padding: '1px 6px', borderRadius: 10, fontWeight: 600 }}>ADULT</span>}
            </div>
          ))}
          {filtered.length === 0 && <div style={{ padding: '10px 16px', color: '#666', fontSize: 14 }}>No athletes found</div>}
        </div>
      )}
    </div>
  );
}

/* ===================== FEET+INCHES INPUT ===================== */
function FeetInchesInput({ value, onChange, style = {} }) {
  const [feet, setFeet] = useState(''); const [inches, setInches] = useState('');
  // Remember the last value we emitted so our OWN round-trip doesn't re-hydrate
  // the fields. Without this, typing "6" in feet emits "72", which came back and
  // forced a "0" into the inches box — so typing 5 next read as "50". Now feet
  // stands alone (blank inches = 0 in), and we only re-read `value` on a real
  // external change (editing an existing jump, or a reset to '').
  const lastEmitted = useRef(null);
  useEffect(() => {
    if (value === lastEmitted.current) return;
    if (value === '' || value === undefined || value === null) { setFeet(''); setInches(''); }
    else { const total = parseFloat(value); if (!isNaN(total)) { setFeet(String(Math.floor(total / 12))); const rem = parseFloat((total % 12).toFixed(1)); setInches(rem === 0 ? '' : String(rem)); } }
    lastEmitted.current = value;
  }, [value]);
  const handleChange = (nf, ni) => { setFeet(nf); setInches(ni); const f = nf !== '' ? parseInt(nf) : 0; const i = ni !== '' ? parseFloat(ni) : 0; const emit = (nf === '' && ni === '') ? '' : String(f * 12 + i); lastEmitted.current = emit; onChange(emit); };
  const s = { width: 44, padding: '8px 4px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 6, color: '#fff', fontSize: 14, textAlign: 'center', ...style };
  return (<div style={{ display: 'flex', gap: 2, alignItems: 'center', justifyContent: 'center' }}><input type="number" min="0" max="12" placeholder="ft" value={feet} onChange={(e) => handleChange(e.target.value, inches)} onWheel={preventScrollChange} style={s} /><span style={{ color: '#666', fontSize: 14 }}>'</span><input type="number" min="0" max="11.9" step="0.5" placeholder="in" value={inches} onChange={(e) => handleChange(feet, e.target.value)} onWheel={preventScrollChange} style={s} /><span style={{ color: '#666', fontSize: 14 }}>"</span></div>);
}

/* ===================== ROW TIME INPUT ===================== */
function RowTimeInput({ value, onChange }) {
  const [minutes, setMinutes] = useState(''); const [seconds, setSeconds] = useState(''); const [initialized, setInitialized] = useState(false);
  useEffect(() => {
    if (!initialized && value !== '' && value !== undefined && value !== null) { const total = parseFloat(value); if (!isNaN(total)) { setMinutes(String(Math.floor(total / 60))); setSeconds(String((total % 60).toFixed(1))); } setInitialized(true); }
    else if (!value) { if (initialized) { setMinutes(''); setSeconds(''); } }
  }, [value, initialized]);
  const handleChange = (m, s) => { setMinutes(m); setSeconds(s); const mVal = m !== '' ? parseInt(m) : 0; const sVal = s !== '' ? parseFloat(s) : 0; onChange(m === '' && s === '' ? '' : String(mVal * 60 + sVal)); };
  const s = { width: 50, padding: '8px 4px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 6, color: '#fff', fontSize: 14, textAlign: 'center' };
  return (<div style={{ display: 'flex', gap: 2, alignItems: 'center', justifyContent: 'center' }}><input type="number" min="0" max="5" placeholder="min" value={minutes} onChange={(e) => handleChange(e.target.value, seconds)} onWheel={preventScrollChange} style={s} /><span style={{ color: '#666', fontSize: 14 }}>:</span><input type="number" min="0" max="59.9" step="0.1" placeholder="sec" value={seconds} onChange={(e) => handleChange(minutes, e.target.value)} onWheel={preventScrollChange} style={{ ...s, width: 60 }} /></div>);
}

/* ===================== SIMPLE CHART ===================== */
// Catmull-Rom -> cubic bezier so the line reads as a smooth curve instead of jagged segments
function smoothLinePath(pts) {
  if (!pts || pts.length === 0) return '';
  if (pts.length === 1) return 'M ' + pts[0].x + ' ' + pts[0].y;
  if (pts.length === 2) return 'M ' + pts[0].x + ' ' + pts[0].y + ' L ' + pts[1].x + ' ' + pts[1].y;
  const t = 0.16; // tension: low = gentle smoothing, no overshoot
  let d = 'M ' + pts[0].x + ' ' + pts[0].y;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i]; const p1 = pts[i]; const p2 = pts[i + 1]; const p3 = pts[i + 2] || p2;
    const c1x = p1.x + (p2.x - p0.x) * t; const c1y = p1.y + (p2.y - p0.y) * t;
    const c2x = p2.x - (p3.x - p1.x) * t; const c2y = p2.y - (p3.y - p1.y) * t;
    d += ' C ' + c1x + ' ' + c1y + ' ' + c2x + ' ' + c2y + ' ' + p2.x + ' ' + p2.y;
  }
  return d;
}

// Rounded-rect path helper for canvas
function roundRectPath(ctx, x, y, w, h, r) { const rr = Math.min(r, w / 2, h / 2); ctx.beginPath(); ctx.moveTo(x + rr, y); ctx.arcTo(x + w, y, x + w, y + h, rr); ctx.arcTo(x + w, y + h, x, y + h, rr); ctx.arcTo(x, y + h, x, y, rr); ctx.arcTo(x, y, x + w, y, rr); ctx.closePath(); }
// Traces the same Catmull-Rom smoothing as smoothLinePath() onto a canvas context (caller handles fill/stroke)
function traceSmoothPath(ctx, pts) { if (!pts || pts.length === 0) return; ctx.moveTo(pts[0].x, pts[0].y); if (pts.length === 1) return; if (pts.length === 2) { ctx.lineTo(pts[1].x, pts[1].y); return; } const t = 0.16; for (let i = 0; i < pts.length - 1; i++) { const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2; const c1x = p1.x + (p2.x - p0.x) * t, c1y = p1.y + (p2.y - p0.y) * t, c2x = p2.x - (p3.x - p1.x) * t, c2y = p2.y - (p3.y - p1.y) * t; ctx.bezierCurveTo(c1x, c1y, c2x, c2y, p2.x, p2.y); } }

// Builds a branded, story-sized (1080x1920) PNG of a progress chart. Drawn synchronously on a canvas
// (no async image load) so the Web Share API stays inside the user gesture — on iOS this opens the
// share sheet (Save to Photos / post to a story); on desktop it falls back to a download.
function exportProgressShareImage({ athleteName, testName, prText, data, direction, testDef, rangeText }) {
  if (!data || data.length === 0) return;
  const W = 1080, H = 1920;
  const values = data.map(d => d.value); const minVal = Math.min(...values); const maxVal = Math.max(...values);
  const range = maxVal - minVal || 1; const rawStep = range / 4;
  const niceSteps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 25, 50, 100];
  const step = niceSteps.find(s => s >= rawStep) || rawStep;
  const chartMin = Math.floor(minVal / step) * step - step; const chartMax = Math.ceil(maxVal / step) * step + step;
  const chartRange = chartMax - chartMin || 1; const yLabels = [];
  for (let v = chartMin; v <= chartMax + step * 0.01; v += step) yLabels.push(Math.round(v * 100) / 100);
  const plotL = 170, plotR = 950, plotTop = 860, plotBot = 1620; const plotW = plotR - plotL, plotH = plotBot - plotTop;
  const n = data.length;
  const getX = (i) => n === 1 ? plotL + plotW / 2 : plotL + (i / (n - 1)) * plotW;
  const getY = (val) => plotBot - ((val - chartMin) / chartRange) * plotH;
  const points = data.map((d, i) => ({ x: getX(i), y: getY(d.value), value: d.value, date: d.date }));
  const bestValue = direction === 'lower' ? minVal : maxVal;
  const fmtVal = (v) => testDef ? formatTestValueByDef(testDef, v) : v;
  const fmtY = (v) => { if (testDef && testDef.feet_inches) return formatFeetInches(v); if (testDef && testDef.row_time) return formatRowTime(v); return Number.isInteger(v) ? v : v.toFixed(1); };
  const maxDates = Math.min(n, 6); const dStep = Math.max(1, Math.ceil(n / maxDates));
  const showDate = (i) => { if (i === 0 || i === n - 1) return true; if (i % dStep !== 0) return false; return (n - 1 - i) >= dStep; };
  const vStep = Math.max(1, Math.ceil(n / 9));
  const showValue = (i) => n <= 10 || i === 0 || i === n - 1 || points[i].value === bestValue || i % vStep === 0;
  const labelBelow = (i) => { const cur = points[i].value; const ns = []; if (i > 0) ns.push(points[i - 1].value); if (i < n - 1) ns.push(points[i + 1].value); return ns.length > 0 && ns.every(v => cur < v); };
  const pry = getY(bestValue);
  const BLACK = '"Arial Black", Arial, sans-serif', SANS = 'Arial, sans-serif';

  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0a1628'; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(0,212,255,0.18)'; ctx.lineWidth = 3; roundRectPath(ctx, 40, 40, W - 80, H - 80, 32); ctx.stroke();
  ctx.textAlign = 'center';
  ctx.fillStyle = '#00d4ff'; ctx.font = '900 62px ' + BLACK; ctx.fillText('WILMINGTON STRENGTH', W / 2, 190);
  ctx.fillStyle = '#9fb3c8'; ctx.font = '30px ' + SANS; ctx.fillText('PERFORMANCE TRACKING', W / 2, 244);
  ctx.strokeStyle = 'rgba(255,255,255,0.12)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(170, 296); ctx.lineTo(W - 170, 296); ctx.stroke();
  ctx.fillStyle = '#ffffff'; ctx.font = '900 90px ' + BLACK; ctx.fillText(String(athleteName || ''), W / 2, 416);
  ctx.fillStyle = '#00d4ff'; ctx.font = '44px ' + SANS; ctx.fillText(String(testName || '').toUpperCase() + ' PROGRESS', W / 2, 490);
  if (prText) {
    ctx.font = '900 54px ' + BLACK; const tw = ctx.measureText(prText).width;
    const pillW = Math.min(960, Math.max(440, tw + 120)); const pillX = (W - pillW) / 2;
    ctx.fillStyle = 'rgba(0,255,136,0.14)'; roundRectPath(ctx, pillX, 548, pillW, 110, 55); ctx.fill();
    ctx.strokeStyle = '#00ff88'; ctx.lineWidth = 3; roundRectPath(ctx, pillX, 548, pillW, 110, 55); ctx.stroke();
    ctx.fillStyle = '#00ff88'; ctx.textBaseline = 'middle'; ctx.fillText(prText, W / 2, 605); ctx.textBaseline = 'alphabetic';
  }
  ctx.fillStyle = 'rgba(255,255,255,0.03)'; roundRectPath(ctx, 80, 760, W - 160, 940, 28); ctx.fill();
  yLabels.forEach((val) => { const y = getY(val); if (y < plotTop - 5 || y > plotBot + 5) return; ctx.strokeStyle = 'rgba(255,255,255,0.07)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(plotL, y); ctx.lineTo(plotR, y); ctx.stroke(); ctx.fillStyle = '#8a96a3'; ctx.font = '26px ' + SANS; ctx.textAlign = 'right'; ctx.fillText(String(fmtY(val)), plotL - 18, y + 9); });
  ctx.textAlign = 'center';
  if (n > 1) { const grad = ctx.createLinearGradient(0, plotTop, 0, plotBot); grad.addColorStop(0, 'rgba(0,212,255,0.30)'); grad.addColorStop(1, 'rgba(0,212,255,0)'); ctx.fillStyle = grad; ctx.beginPath(); traceSmoothPath(ctx, points); ctx.lineTo(points[n - 1].x, plotBot); ctx.lineTo(points[0].x, plotBot); ctx.closePath(); ctx.fill(); }
  ctx.strokeStyle = 'rgba(0,255,136,0.7)'; ctx.lineWidth = 2.5; ctx.setLineDash([10, 8]); ctx.beginPath(); ctx.moveTo(plotL, pry); ctx.lineTo(plotR, pry); ctx.stroke(); ctx.setLineDash([]);
  ctx.strokeStyle = '#00d4ff'; ctx.lineWidth = 6; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.beginPath(); traceSmoothPath(ctx, points); ctx.stroke();
  points.forEach((p, i) => {
    const isBest = p.value === bestValue;
    if (isBest) { ctx.strokeStyle = 'rgba(0,255,136,0.3)'; ctx.lineWidth = 5; ctx.beginPath(); ctx.arc(p.x, p.y, 24, 0, Math.PI * 2); ctx.stroke(); }
    ctx.fillStyle = isBest ? '#00ff88' : '#00d4ff'; ctx.beginPath(); ctx.arc(p.x, p.y, isBest ? 15 : 11, 0, Math.PI * 2); ctx.fill(); ctx.strokeStyle = '#0a1628'; ctx.lineWidth = 3; ctx.stroke();
    if (showValue(i)) { ctx.fillStyle = isBest ? '#00ff88' : '#ffffff'; ctx.font = '900 28px ' + BLACK; ctx.fillText(String(fmtVal(p.value)), p.x, labelBelow(i) ? p.y + 44 : p.y - 26); }
    if (showDate(i)) { ctx.fillStyle = '#8a96a3'; ctx.font = '24px ' + SANS; ctx.fillText(String(p.date), p.x, plotBot + 48); }
  });
  if (rangeText) { ctx.fillStyle = '#aab7c4'; ctx.font = '30px ' + SANS; ctx.fillText(rangeText, W / 2, 1772); }
  ctx.fillStyle = '#00d4ff'; ctx.font = '28px ' + SANS; ctx.fillText('wilmington-strength-app.netlify.app', W / 2, H - 70);

  const fileName = `${String(athleteName).replace(/\s+/g, '_')}_${String(testName || 'progress').replace(/\s+/g, '_')}.png`;
  const dataUrl = canvas.toDataURL('image/png');
  const triggerDownload = () => { const link = document.createElement('a'); link.download = fileName; link.href = dataUrl; link.click(); };
  let file = null;
  try { const bin = atob(dataUrl.split(',')[1]); const arr = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i); file = new File([arr], fileName, { type: 'image/png' }); } catch (e) { file = null; }
  if (file && navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
    navigator.share({ files: [file], title: String(athleteName || '') + ' — ' + String(testName || 'Progress') }).catch((err) => { if (!err || err.name !== 'AbortError') triggerDownload(); });
  } else {
    triggerDownload();
  }
}

// Shares a canvas as a PNG via the Web Share API (iOS: Save to Photos / post to
// a story), falling back to a download. Must be called inside a user gesture.
function shareCanvasPNG(canvas, fileName, title) {
  const dataUrl = canvas.toDataURL('image/png');
  const triggerDownload = () => { const link = document.createElement('a'); link.download = fileName; link.href = dataUrl; link.click(); };
  let file = null;
  try { const bin = atob(dataUrl.split(',')[1]); const arr = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i); file = new File([arr], fileName, { type: 'image/png' }); } catch (e) { file = null; }
  if (file && navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
    navigator.share({ files: [file], title }).catch((err) => { if (!err || err.name !== 'AbortError') triggerDownload(); });
  } else {
    triggerDownload();
  }
}

// Builds a branded, story-sized (1080x1920) leaderboard PNG for a single test
// session — ranked best-to-worst, PRs in gold with a trophy. "Rank, record,
// publish." Drawn synchronously so the Web Share API stays in the user gesture.
// rows: [{ name, valueText, isPR }] already sorted best→worst.
function exportSessionLeaderboardImage({ testName, dateText, rows }) {
  if (!rows || rows.length === 0) return;
  const W = 1080, H = 1920;
  const BLACK = '"Arial Black", Arial, sans-serif', SANS = 'Arial, sans-serif';
  const GOLD = '#ffd700', CYAN = '#00d4ff';
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0a1628'; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(0,212,255,0.18)'; ctx.lineWidth = 3; roundRectPath(ctx, 40, 40, W - 80, H - 80, 32); ctx.stroke();

  // Header
  ctx.textAlign = 'center';
  ctx.fillStyle = CYAN; ctx.font = '900 62px ' + BLACK; ctx.fillText('WILMINGTON STRENGTH', W / 2, 176);
  ctx.fillStyle = '#9fb3c8'; ctx.font = '30px ' + SANS; ctx.fillText('PERFORMANCE TRACKING', W / 2, 228);
  ctx.strokeStyle = 'rgba(255,255,255,0.12)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(170, 276); ctx.lineTo(W - 170, 276); ctx.stroke();

  // Title + subtitle
  ctx.fillStyle = '#ffffff'; ctx.font = '900 96px ' + BLACK; ctx.fillText(String(testName || '').toUpperCase(), W / 2, 392);
  ctx.fillStyle = CYAN; ctx.font = '40px ' + SANS;
  const sub = [dateText, `${rows.length} ATHLETE${rows.length !== 1 ? 'S' : ''}`].filter(Boolean).join('  ·  ');
  ctx.fillText(sub, W / 2, 456);

  // Rows
  const startY = 540, endY = 1792;
  const availH = endY - startY;
  const n = rows.length;
  const rowH = Math.min(122, availH / n);
  const nameFont = Math.max(30, Math.round(rowH * 0.36));
  const valFont = Math.max(32, Math.round(rowH * 0.40));
  const rankFont = Math.max(26, Math.round(rowH * 0.30));

  rows.forEach((r, i) => {
    const top = startY + i * rowH;
    const midY = top + rowH / 2;
    const innerY = top + 5, innerH = rowH - 10;
    // Row background
    if (r.isPR) {
      ctx.fillStyle = 'rgba(255,215,0,0.13)'; roundRectPath(ctx, 70, innerY, W - 140, innerH, 16); ctx.fill();
      ctx.fillStyle = GOLD; roundRectPath(ctx, 70, innerY, 10, innerH, 5); ctx.fill();
    } else if (i % 2 === 0) {
      ctx.fillStyle = 'rgba(255,255,255,0.035)'; roundRectPath(ctx, 70, innerY, W - 140, innerH, 16); ctx.fill();
    }
    // Rank
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = r.isPR ? GOLD : '#6b7a8d'; ctx.font = '900 ' + rankFont + 'px ' + BLACK;
    ctx.fillText(String(i + 1), 132, midY);
    // Name (left), truncated to fit
    ctx.textAlign = 'left';
    ctx.fillStyle = r.isPR ? GOLD : '#ffffff'; ctx.font = '900 ' + nameFont + 'px ' + BLACK;
    const nameX = 196, valRightX = W - 96;
    const valStr = (r.isPR ? '🏆 ' : '') + r.valueText;
    ctx.font = '900 ' + valFont + 'px ' + BLACK; const valW = ctx.measureText(valStr).width;
    const nameMaxW = valRightX - valW - 44 - nameX;
    ctx.font = '900 ' + nameFont + 'px ' + BLACK;
    let nm = String(r.name || '');
    if (ctx.measureText(nm).width > nameMaxW) {
      while (nm.length > 1 && ctx.measureText(nm + '…').width > nameMaxW) nm = nm.slice(0, -1);
      nm = nm + '…';
    }
    ctx.fillText(nm, nameX, midY);
    // Value (right)
    ctx.textAlign = 'right';
    ctx.fillStyle = r.isPR ? GOLD : CYAN; ctx.font = '900 ' + valFont + 'px ' + BLACK;
    ctx.fillText(valStr, valRightX, midY);
    ctx.textBaseline = 'alphabetic';
  });

  ctx.textAlign = 'center';
  ctx.fillStyle = CYAN; ctx.font = '28px ' + SANS; ctx.fillText('wilmington-strength-app.netlify.app', W / 2, H - 64);

  const fileName = `${String(testName || 'session').replace(/\s+/g, '_')}_leaderboard.png`;
  shareCanvasPNG(canvas, fileName, `${testName} Leaderboard`);
}

function SimpleChart({ data, direction, testDef, onPointClick }) {
  if (!data || data.length === 0) return null;
  const values = data.map(d => d.value); const minVal = Math.min(...values); const maxVal = Math.max(...values);
  const range = maxVal - minVal || 1; const rawStep = range / 4;
  const niceSteps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 25, 50, 100];
  const step = niceSteps.find(s => s >= rawStep) || rawStep;
  const chartMin = Math.floor(minVal / step) * step - step; const chartMax = Math.ceil(maxVal / step) * step + step;
  const chartRange = chartMax - chartMin || 1; const yLabels = [];
  for (let v = chartMin; v <= chartMax + step * 0.01; v += step) { yLabels.push(Math.round(v * 100) / 100); }
  const width = 100; const height = 200;
  const pointSpacing = data.length > 1 ? width / (data.length - 1) : width / 2;
  const getY = (val) => height - ((val - chartMin) / chartRange) * height;
  const points = data.map((d, i) => ({ x: data.length === 1 ? width / 2 : i * pointSpacing, y: getY(d.value), ...d }));
  const linePath = smoothLinePath(points);
  const areaPath = points.length > 1 ? linePath + ' L ' + points[points.length - 1].x + ' ' + height + ' L ' + points[0].x + ' ' + height + ' Z' : '';
  const bestValue = direction === 'lower' ? minVal : maxVal;
  const formatVal = (v) => testDef ? formatTestValueByDef(testDef, v) : v;
  const formatYLabel = (val) => { if (testDef && testDef.feet_inches) return formatFeetInches(val); if (testDef && testDef.row_time) return formatRowTime(val); return Number.isInteger(val) ? val : val.toFixed(1); };
  // Show at most ~6 date labels, always the first and last, never crowding the forced last one
  const maxDates = Math.min(data.length, 6); const dStep = Math.max(1, Math.ceil(data.length / maxDates));
  const showDate = (i) => { if (i === 0 || i === data.length - 1) return true; if (i % dStep !== 0) return false; return (data.length - 1 - i) >= dStep; };
  // Thin value labels only when the series is dense; always keep first, last and the PR
  const vStep = Math.max(1, Math.ceil(data.length / 9));
  const showValue = (i) => data.length <= 10 || i === 0 || i === data.length - 1 || points[i].value === bestValue || i % vStep === 0;
  // Put the label below valleys and above peaks so neighbouring numbers don't collide
  const labelBelow = (i) => { const cur = points[i].value; const ns = []; if (i > 0) ns.push(points[i - 1].value); if (i < points.length - 1) ns.push(points[i + 1].value); return ns.length > 0 && ns.every(v => cur < v); };
  return (
    <div style={{ padding: '20px 0' }}>
      <svg viewBox={'-40 -24 ' + (width + 58) + ' ' + (height + 56)} style={{ width: '100%', height: 280 }}>
        <defs>
          <linearGradient id="wsChartFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#00d4ff" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#00d4ff" stopOpacity="0" />
          </linearGradient>
        </defs>
        {yLabels.map((val, i) => { const y = getY(val); if (y < -5 || y > height + 5) return null; return (<g key={i}><line x1={0} y1={y} x2={width} y2={y} stroke="rgba(255,255,255,0.07)" strokeWidth="0.8" /><text x={-8} y={y + 3} fill="#888" fontSize="8" textAnchor="end">{formatYLabel(val)}</text></g>); })}
        {areaPath && <path d={areaPath} fill="url(#wsChartFill)" stroke="none" />}
        <line x1={0} y1={getY(bestValue)} x2={width} y2={getY(bestValue)} stroke="#00ff88" strokeWidth="1.2" strokeDasharray="4,4" strokeOpacity="0.7" />
        <text x={1} y={getY(bestValue) - 4} fill="#00ff88" fontSize="8" fontWeight="700">{'PR ' + formatVal(bestValue)}</text>
        <path d={linePath} fill="none" stroke="#00d4ff" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
        {points.map((p, i) => { const isBest = p.value === bestValue; return (<g key={i} style={{ cursor: onPointClick ? 'pointer' : 'default' }} onClick={() => onPointClick && onPointClick(p)}>{isBest && <circle cx={p.x} cy={p.y} r="9" fill="none" stroke="#00ff88" strokeOpacity="0.3" strokeWidth="2" />}<circle cx={p.x} cy={p.y} r={isBest ? 6 : 4} fill={isBest ? '#00ff88' : '#00d4ff'} stroke="#0a1628" strokeWidth="1" />{showValue(i) && <text x={p.x} y={labelBelow(i) ? p.y + 15 : p.y - 10} fill={isBest ? '#00ff88' : '#fff'} fontSize="9" fontWeight="700" textAnchor="middle">{formatVal(p.value)}</text>}{showDate(i) && <text x={p.x} y={height + 16} fill="#888" fontSize="7.5" textAnchor="middle">{p.date}</text>}</g>); })}
      </svg>
    </div>
  );
}

/* ===================== MAIN APP ===================== */
export default function App() {
  // Wall-display deep link. Launching the app at ?tv=records (or ?tv=board) boots
  // straight into the Record Board TV mode; ?tv=adult boots the Adult Program TV
  // mode. Lets the gym's Fire Stick recover in one step after any reload/restart.
  const initialTv = (() => { try { return new URLSearchParams(window.location.search).get('tv'); } catch { return null; } })();
  const kiosk = initialTv === 'records' || initialTv === 'board' || initialTv === 'adult';
  const [page, setPage] = useState(initialTv === 'adult' ? 'adultprogram' : (kiosk ? 'recordboard' : 'entry'));
  // Nav starts expanded on wide screens, collapsed on phones (saves half the screen).
  const [navOpen, setNavOpen] = useState(() => typeof window !== 'undefined' && window.innerWidth > 900);
  const [focusAthlete, setFocusAthlete] = useState(null);
  const [focusTest, setFocusTest] = useState(null);
  const [athletesReferrer, setAthletesReferrer] = useState(null);
  const goToAthlete = (id) => { setFocusTest(null); setAthletesReferrer(null); setFocusAthlete(id); setPage('athletes'); };
  const goToAthleteChart = (id, testId) => { setFocusTest(testId || null); setAthletesReferrer('recentprs'); setFocusAthlete(id); setPage('athletes'); };
  const [athletes, setAthletes] = useState([]);
  const [results, setResults] = useState([]);
  const [testDefs, setTestDefs] = useState([]);
  const [assessments, setAssessments] = useState([]);
  const [adultPrograms, setAdultPrograms] = useState([]);
  const [notification, setNotification] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  const getTestById = (id) => testDefs.find(t => t.id === id) || null;
  const getYouthTests = () => testDefs.filter(t => t.athlete_type === 'athlete' || t.athlete_type === 'both');
  const getAdultTests = () => testDefs.filter(t => t.athlete_type === 'adult' || t.athlete_type === 'both');
  const getTestsForType = (type) => {
    const list = type === 'adult' ? getAdultTests() : getYouthTests();
    const grouped = {};
    list.forEach(t => { const cat = t.category_label || t.category; if (!grouped[cat]) grouped[cat] = []; grouped[cat].push(t); });
    return grouped;
  };

  // Fetch every result. The table can be several thousand rows, so instead of
  // walking pages one-at-a-time (which, when the backend is slow, stacks 10+
  // sequential round-trips into minutes of blank screen), we read the count once
  // and pull all pages IN PARALLEL. Falls back to sequential paging if the count
  // query fails.
  const fetchAllResults = async () => {
    const PAGE = 1000;
    const head = await supabase.from('results').select('id', { count: 'exact', head: true });
    const total = head.count;
    if (total == null) {
      let all = [], from = 0;
      while (true) {
        const { data: batch } = await supabase.from('results').select('*').range(from, from + PAGE - 1);
        if (batch && batch.length) all = all.concat(batch);
        if (!batch || batch.length < PAGE) break;
        from += PAGE;
      }
      return all;
    }
    const pages = Math.max(1, Math.ceil(total / PAGE));
    const reqs = [];
    for (let p = 0; p < pages; p++) reqs.push(supabase.from('results').select('*').range(p * PAGE, p * PAGE + PAGE - 1));
    const parts = await Promise.all(reqs);
    return parts.flatMap(r => r.data || []);
  };

  const loadData = async () => {
    // 1) Paint instantly from the last good snapshot if we have one, so a slow
    //    backend never shows a frozen "Loading..." screen.
    const cached = readCache();
    if (cached) {
      if (cached.testDefs) setTestDefs(cached.testDefs);
      if (cached.athletes) setAthletes(cached.athletes);
      if (cached.results) setResults(cached.results);
      if (cached.assessments) setAssessments(cached.assessments);
      if (cached.adultPrograms) setAdultPrograms(cached.adultPrograms);
      setLoading(false);
    }
    // 2) Refresh from the network in parallel. Cached screen stays up meanwhile.
    try {
      const [tdRes, adRes, allResults, asmtRes, aprogRes] = await Promise.all([
        supabase.from('tests').select('*').eq('active', true).order('sort_order'),
        supabase.from('athletes').select('*').order('first_name'),
        fetchAllResults(),
        supabase.from('athlete_assessments').select('*'),
        supabase.from('adult_programs').select('*').order('month_key', { ascending: false }),
      ]);
      const td = tdRes.data, ad = adRes.data, asmts = asmtRes.data, aprogs = aprogRes.data;
      if (td) setTestDefs(td);
      if (ad) setAthletes(ad);
      setResults(allResults);
      if (asmts) setAssessments(asmts);
      if (aprogs) setAdultPrograms(aprogs);
      writeCache({ testDefs: td, athletes: ad, results: allResults, assessments: asmts, adultPrograms: aprogs });
      setLoadError(false);
    } catch (e) {
      // Network/API failure. If we already painted from cache, just keep showing
      // it. If this was a cold first load with no cache, surface a retry instead
      // of hanging forever on the loading screen.
      if (!cached) setLoadError(true);
    } finally {
      setLoading(false);
    }
  };

  const saveAssessment = async (athleteId, fields) => {
    const payload = {
      athlete_id: athleteId,
      school: fields.school || '',
      how_heard: fields.how_heard || '',
      sports: fields.sports || '',
      goals: fields.goals || '',
      training_history: fields.training_history || '',
      injury_history: fields.injury_history || '',
      notes: fields.notes || '',
      assessment_type: fields.assessment_type || 'athlete',
      adult_data: fields.adult_data || null,
      updated_at: new Date().toISOString(),
    };
    const { data, error } = await supabase.from('athlete_assessments').upsert(payload, { onConflict: 'athlete_id' }).select();
    if (error) { showNotification('Error saving assessment', 'error'); return; }
    if (data && data[0]) {
      setAssessments(prev => {
        const filtered = prev.filter(a => a.athlete_id !== athleteId);
        return [...filtered, data[0]];
      });
      showNotification('Assessment saved!');
    }
  };

  const getAssessment = (athleteId) => assessments.find(a => a.athlete_id === athleteId) || null;
  useEffect(() => { loadData(); }, []);

  // Wall-display self-heal (kiosk mode only, launched via ?tv=...). Reload every few
  // hours to clear browser memory (Silk leaks over an all-day run) and pull fresh
  // data, and reload the moment connectivity returns after a drop. The ?tv= param
  // means every reload boots straight back into whatever TV view is active.
  useEffect(() => {
    if (!kiosk) return;
    const reload = () => { try { window.location.reload(); } catch {} };
    const t = setInterval(reload, 3 * 60 * 60 * 1000); // every 3 hours
    window.addEventListener('online', reload);
    return () => { clearInterval(t); window.removeEventListener('online', reload); };
  }, [kiosk]);

  // If a load finishes empty on the wall display (fetch failed / network blip), it
  // sits on a blank board until someone notices. Give it 60s, then self-heal.
  useEffect(() => {
    if (!kiosk || loading || results.length > 0) return;
    const t = setTimeout(() => { try { window.location.reload(); } catch {} }, 60000);
    return () => clearTimeout(t);
  }, [kiosk, loading, results.length]);

  const showNotification = (message, type = 'success') => { setNotification({ message, type }); setTimeout(() => setNotification(null), 4000); };

  const addAthlete = async (athlete) => {
    const age = athlete.birthday ? calculateAge(athlete.birthday) : null;
    const { data, error } = await supabase.from('athletes').insert([{ first_name: athlete.firstName, last_name: athlete.lastName, email: athlete.email || '', phone: athlete.phone || '', birthday: athlete.birthday || null, age, gender: athlete.gender, status: 'Active', type: athlete.type || 'athlete', club: athlete.club || null, club_group: athlete.club_group || null }]).select();
    if (data) { setAthletes([...athletes, data[0]].sort((a, b) => a.first_name.localeCompare(b.first_name))); showNotification(athlete.firstName + ' ' + athlete.lastName + ' added!'); }
    if (error) showNotification('Error adding athlete', 'error');
    return data ? data[0] : null;
  };

  const updateAthlete = async (id, updates) => {
    const age = updates.birthday ? calculateAge(updates.birthday) : null;
    const { error } = await supabase.from('athletes').update({ first_name: updates.firstName, last_name: updates.lastName, email: updates.email, phone: updates.phone, birthday: updates.birthday || null, age, gender: updates.gender, status: updates.status, type: updates.type || 'athlete' }).eq('id', id);
    if (!error) { setAthletes(athletes.map(a => a.id === id ? { ...a, first_name: updates.firstName, last_name: updates.lastName, email: updates.email, phone: updates.phone, birthday: updates.birthday, age, gender: updates.gender, status: updates.status, type: updates.type || 'athlete' } : a)); showNotification('Athlete updated!'); }
  };

  const deleteAthlete = async (id, athleteName) => {
    if (!window.confirm(`Delete ${athleteName} and ALL their test results? This cannot be undone.`)) return;
    await supabase.from('results').delete().eq('athlete_id', id);
    const { error } = await supabase.from('athletes').delete().eq('id', id);
    if (!error) { setAthletes(athletes.filter(a => a.id !== id)); setResults(results.filter(r => r.athlete_id !== id)); setAssessments(assessments.filter(a => a.athlete_id !== id)); showNotification(`${athleteName} deleted`); }
  };

  const deleteResult = async (resultId) => {
    const { error } = await supabase.from('results').delete().eq('id', resultId);
    if (!error) { setResults(results.filter(r => r.id !== resultId)); showNotification('Result deleted'); }
  };

  const updateResult = async (resultId, updates) => {
    const td = getTestById(updates.testId);
    const cv = td && td.convert_formula ? applyConversion(td, updates.rawValue) : updates.rawValue;
    const { error } = await supabase.from('results').update({ test_date: updates.testDate, raw_value: updates.rawValue, converted_value: cv }).eq('id', resultId);
    if (!error) { setResults(results.map(r => r.id === resultId ? { ...r, test_date: updates.testDate, raw_value: updates.rawValue, converted_value: cv } : r)); showNotification('Result updated!'); }
  };

  const logResults = async (resultsToLog) => {
    let prCount = 0; const newResults = []; const failed = [];
    for (const result of resultsToLog) {
      const td = getTestById(result.testId);
      // Idempotency: if this exact entry (athlete + test + date + value) is already
      // saved, skip it. Makes re-submitting after a partial failure safe — the ones
      // that went through aren't duplicated, only the failures retry.
      const already = results.find(r => r.athlete_id === result.athleteId && r.test_id === result.testId && String(r.test_date).slice(0, 10) === result.testDate && Math.abs(parseFloat(r.converted_value) - result.convertedValue) < 1e-6)
        || newResults.find(r => r.athlete_id === result.athleteId && r.test_id === result.testId && Math.abs(parseFloat(r.converted_value) - result.convertedValue) < 1e-6);
      if (already) { newResults.push(already); continue; }
      const prev = results.filter(r => r.athlete_id === result.athleteId && r.test_id === result.testId);
      let isPR = prev.length === 0;
      if (!isPR && td) {
        const best = td.direction === 'higher' ? Math.max(...prev.map(r => parseFloat(r.converted_value))) : Math.min(...prev.map(r => parseFloat(r.converted_value)));
        isPR = td.direction === 'higher' ? result.convertedValue > best : result.convertedValue < best;
      }
      const insertRow = { athlete_id: result.athleteId, test_id: result.testId, test_date: result.testDate, raw_value: result.rawValue, converted_value: result.convertedValue, unit: result.unit, is_pr: isPR };
      if (result.estimated) { insertRow.estimated = true; insertRow.est_reps = result.estReps; }
      if (Array.isArray(result.reps) && result.reps.length > 0) {
        insertRow.reps = result.reps;
        insertRow.best_time = result.bestTime;
        insertRow.avg_time = result.avgTime;
        insertRow.drop_off_pct = result.dropOffPct;
      }
      // Insert and VERIFY it landed; retry once on a transient failure (slow backend).
      let saved = null;
      for (let attempt = 0; attempt < 2 && !saved; attempt++) {
        try { const res = await supabase.from('results').insert([insertRow]).select(); if (!res.error && res.data && res.data[0]) saved = res.data[0]; } catch {}
        if (!saved && attempt === 0) await new Promise(r => setTimeout(r, 500));
      }
      if (saved) { newResults.push(saved); if (isPR) prCount++; } else { failed.push(result); }
    }
    if (newResults.length) setResults(prev => { const have = new Set(prev.map(r => r.id)); return [...prev, ...newResults.filter(r => !have.has(r.id))]; });
    if (failed.length > 0) showNotification(`❌ ${failed.length} result${failed.length > 1 ? 's' : ''} did NOT save — nothing was cleared, press Submit again to retry`, 'error');
    else if (prCount > 0) showNotification('🏆 ' + prCount + ' NEW PR' + (prCount > 1 ? 's' : '') + '! Results logged!', 'pr');
    else showNotification(newResults.length + ' result' + (newResults.length !== 1 ? 's' : '') + ' logged!');
    return newResults;
  };

  // Combine entry: one fast save per athlete/test. Overwrites any existing entry
  // for that athlete+test TODAY (so fixing a typo doesn't leave a duplicate row),
  // computes the PR flag against the athlete's history before today, and logs it
  // as a normal result. Returns { row, isPR } so the Combine tab can flash feedback.
  const logCombineResult = async (athleteId, testId, rawValue) => {
    const td = getTestById(testId);
    const raw = parseFloat(rawValue);
    if (isNaN(raw)) return null;
    const cv = td && td.convert_formula ? applyConversion(td, raw) : raw;
    const today = new Date().toISOString().split('T')[0];
    const prior = results.filter(r => r.athlete_id === athleteId && r.test_id === testId && r.test_date !== today);
    let isPR = prior.length === 0;
    if (!isPR && td) {
      const best = td.direction === 'higher' ? Math.max(...prior.map(r => parseFloat(r.converted_value))) : Math.min(...prior.map(r => parseFloat(r.converted_value)));
      isPR = td.direction === 'higher' ? cv > best : cv < best;
    }
    // Insert FIRST and CHECK the result. A silent failure here was how combine
    // times got lost — now the caller is told so the coach can retry. We only
    // delete an earlier same-day duplicate AFTER a confirmed insert, so a slow or
    // failing backend can never delete good data and leave nothing in its place.
    const { data, error } = await supabase.from('results').insert([{ athlete_id: athleteId, test_id: testId, test_date: today, raw_value: raw, converted_value: cv, unit: td ? td.unit : null, is_pr: isPR }]).select();
    if (error || !data || !data[0]) return { error: true, message: error ? error.message : 'no response' };
    const dupes = results.filter(r => r.athlete_id === athleteId && r.test_id === testId && r.test_date === today);
    if (dupes.length) { try { await supabase.from('results').delete().in('id', dupes.map(r => r.id)); } catch {} }
    setResults(prev => [...prev.filter(r => !(r.athlete_id === athleteId && r.test_id === testId && r.test_date === today)), data[0]]);
    return { row: data[0], isPR };
  };

  // Add or remove an athlete from the combine roster (shared across all coaches).
  const setCombineMember = async (athleteId, inCombine) => {
    const { error } = await supabase.from('athletes').update({ in_combine: inCombine }).eq('id', athleteId);
    if (!error) setAthletes(prev => prev.map(a => a.id === athleteId ? { ...a, in_combine: inCombine } : a));
  };

  const getPR = (athleteId, testId) => {
    const td = getTestById(testId);
    if (!td) return null;
    const ar = results.filter(r => r.athlete_id === athleteId && r.test_id === testId);
    if (ar.length === 0) return null;
    return td.direction === 'higher' ? Math.max(...ar.map(r => parseFloat(r.converted_value))) : Math.min(...ar.map(r => parseFloat(r.converted_value)));
  };

  const getPRResult = (athleteId, testId) => {
    const td = getTestById(testId);
    if (!td) return null;
    const ar = results.filter(r => r.athlete_id === athleteId && r.test_id === testId);
    if (ar.length === 0) return null;
    const sorted = [...ar].sort((a, b) => td.direction === 'higher' ? parseFloat(b.converted_value) - parseFloat(a.converted_value) : parseFloat(a.converted_value) - parseFloat(b.converted_value));
    return sorted[0];
  };

  if (loadError && !loading) return (
    <div style={{ minHeight: '100vh', background: '#0a1628', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 18, padding: 24, textAlign: 'center', fontFamily: "'Archivo', sans-serif" }}>
      <div style={{ color: '#FFA500', fontSize: 22, fontWeight: 800 }}>Can't reach the server right now</div>
      <div style={{ color: '#8ea3bc', fontSize: 15, maxWidth: 420, lineHeight: 1.5 }}>The database is slow or unreachable (this is on Supabase's end, not your data). Give it a few seconds and try again.</div>
      <button onClick={() => { setLoadError(false); setLoading(true); loadData(); }} style={{ padding: '12px 28px', background: 'linear-gradient(135deg, #00d4ff 0%, #0099cc 100%)', border: 'none', borderRadius: 8, color: '#0a1628', fontSize: 15, fontWeight: 700, cursor: 'pointer' }}>Try again</button>
    </div>
  );
  if (loading) return (<div style={{ minHeight: '100vh', background: '#0a1628', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10, color: '#00d4ff', fontSize: 20, fontFamily: "'Archivo', sans-serif" }}><div>Loading…</div><div style={{ color: '#5c6c82', fontSize: 13 }}>Pulling the latest results</div></div>);

  const navItems = [
    { id: 'entry', label: 'Test Entry' },
    { id: 'athletes', label: 'Athletes' },
    { id: 'profiles', label: '📊 Profiles' },
    { id: 'recentprs', label: '🔥 Recent PRs' },
    { id: 'jumpcalc', label: '📏 Jump Calc' },
    { id: 'recordboard', label: '🏆 Record Board' },
    { id: 'testsettings', label: '⚙️ Tests' },
    { id: 'progressreports', label: '📋 Reports' },
    { id: 'mphclub', label: '🏎️ MPH Club' },
    { id: 'assessments', label: '📝 Assessments' },
    { id: 'adultprogram', label: '💪 Adult Program' },
  ];

  return (
    <div style={{ minHeight: '100vh', background: 'linear-gradient(135deg, #0a1628 0%, #1a1a2e 50%, #16213e 100%)', fontFamily: "'Archivo', 'Helvetica Neue', sans-serif", color: '#e8e8e8' }}>
      <link href="https://fonts.googleapis.com/css2?family=Archivo:wght@400;500;600;700;800;900&family=Archivo+Black&display=swap" rel="stylesheet" />
      <header style={{ background: 'rgba(0,0,0,0.4)', borderBottom: '1px solid rgba(255,255,255,0.1)', padding: '16px 24px', position: 'sticky', top: 0, zIndex: 100, backdropFilter: 'blur(10px)' }}>
        <div style={{ maxWidth: 1200, margin: '0 auto', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{ width: 44, height: 44, background: 'linear-gradient(135deg, #00d4ff 0%, #0099cc 100%)', borderRadius: 8, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: "'Archivo Black', sans-serif", fontSize: 22, color: '#0a1628' }}>W</div>
            <div><div style={{ fontFamily: "'Archivo Black', sans-serif", fontSize: 20, letterSpacing: 1 }}>WILMINGTON STRENGTH</div><div style={{ fontSize: 11, color: '#00d4ff', letterSpacing: 2, textTransform: 'uppercase' }}>Performance Tracking</div></div>
          </div>
          <nav style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 8 }}>
            <button onClick={() => setNavOpen(o => !o)} style={{ padding: '10px 18px', background: 'rgba(0,212,255,0.12)', border: '1px solid rgba(0,212,255,0.35)', borderRadius: 6, color: '#00d4ff', fontWeight: 700, cursor: 'pointer', fontSize: 14, display: 'flex', alignItems: 'center', gap: 8 }}>
              <span>{(navItems.find(i => i.id === page) || {}).label || 'Menu'}</span>
              <span style={{ fontSize: 12 }}>{navOpen ? '▲' : '▼'}</span>
            </button>
            {navOpen && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                {navItems.map(item => (<button key={item.id} onClick={() => { setPage(item.id); if (typeof window !== 'undefined' && window.innerWidth <= 900) setNavOpen(false); }} style={{ padding: '10px 20px', background: page === item.id ? 'linear-gradient(135deg, #00d4ff 0%, #0099cc 100%)' : 'rgba(255,255,255,0.05)', border: 'none', borderRadius: 6, color: page === item.id ? '#0a1628' : '#e8e8e8', fontWeight: page === item.id ? 700 : 500, cursor: 'pointer', fontSize: 14 }}>{item.label}</button>))}
              </div>
            )}
          </nav>
        </div>
      </header>
      {notification && (<div style={{ position: 'fixed', top: 80, left: '50%', transform: 'translateX(-50%)', padding: '16px 32px', background: notification.type === 'pr' ? 'linear-gradient(135deg, #00ff88 0%, #00cc6a 100%)' : 'linear-gradient(135deg, #00d4ff 0%, #0099cc 100%)', borderRadius: 8, color: '#0a1628', fontWeight: 700, fontSize: 16, zIndex: 1000, boxShadow: '0 10px 40px rgba(0,212,255,0.3)' }}>{notification.message}</div>)}
      <main style={{ maxWidth: 1200, margin: '0 auto', padding: '32px 24px' }}>
        {page === 'entry' && <TestEntryPage athletes={athletes} results={results} logResults={logResults} getPR={getPR} getPRResult={getPRResult} getTestById={getTestById} getTestsForType={getTestsForType} addAthlete={addAthlete} />}
        {page === 'athletes' && <AthletesPage athletes={athletes} addAthlete={addAthlete} updateAthlete={updateAthlete} deleteAthlete={deleteAthlete} results={results} getPR={getPR} getPRResult={getPRResult} getTestById={getTestById} getTestsForType={getTestsForType} testDefs={testDefs} deleteResult={deleteResult} updateResult={updateResult} getAssessment={getAssessment} saveAssessment={saveAssessment} focusAthlete={focusAthlete} focusTest={focusTest} referrer={athletesReferrer} onReturnToReferrer={() => { setAthletesReferrer(null); setFocusTest(null); setPage('recentprs'); }} clearFocusAthlete={() => { setFocusAthlete(null); setFocusTest(null); }} />}
        {page === 'recentprs' && <RecentPRsPage athletes={athletes} results={results} getTestById={getTestById} testDefs={testDefs} onSelectAthlete={goToAthlete} onSelectResult={goToAthleteChart} />}
        {page === 'jumpcalc' && <JumpCalcPage athletes={athletes} setAthletes={setAthletes} results={results} logResults={logResults} getPR={getPR} showNotification={showNotification} />}
        {page === 'profiles' && <AthleteProfilePage athletes={athletes} results={results} getTestById={getTestById} />}
        {page === 'recordboard' && <RecordBoardPage athletes={athletes} results={results} testDefs={testDefs} getTestById={getTestById} autoTvMode={kiosk && initialTv !== 'adult'} kiosk={kiosk} />}
        {page === 'testsettings' && <TestSettingsPage testDefs={testDefs} setTestDefs={setTestDefs} showNotification={showNotification} />}
        {page === 'progressreports' && <ProgressReportsPage athletes={athletes} results={results} testDefs={testDefs} getTestById={getTestById} showNotification={showNotification} onSelectAthlete={goToAthlete} />}
        {page === 'mphclub' && <MphClubPage athletes={athletes} results={results} />}
        {page === 'assessments' && <AssessmentsPage athletes={athletes} getAssessment={getAssessment} saveAssessment={saveAssessment} addAthlete={addAthlete} logResults={logResults} getTestById={getTestById} showNotification={showNotification} />}
        {page === 'adultprogram' && <AdultProgramPage athletes={athletes} results={results} getTestById={getTestById} adultPrograms={adultPrograms} autoTvMode={kiosk && initialTv === 'adult'} kiosk={kiosk} />}
      </main>
      <style>{`* { box-sizing: border-box; } input, select, button { font-family: inherit; } input:focus, select:focus { outline: 2px solid #00d4ff; outline-offset: 2px; } input[type=number]::-webkit-inner-spin-button, input[type=number]::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; } input[type=number] { -moz-appearance: textfield; appearance: textfield; }`}</style>
    </div>
  );
}


/* ===================== TEST ENTRY PAGE ===================== */
// Persist the in-progress roster so setting up early / putting the phone down /
// accidentally tapping another tab doesn't lose it. Auto-expires so it doesn't
// carry a stale class into the next session.
const TE_KEY = 'ws_testentry_v2';
const TE_MAX_AGE_MS = 3 * 60 * 60 * 1000; // 3 hours
function TestEntryPage({ athletes, results, logResults, getPR, getPRResult, getTestById, getTestsForType, addAthlete }) {
  // Read saved state ONCE on mount, only if it's fresh (< 3h old).
  const [saved] = useState(() => {
    try {
      const raw = window.localStorage.getItem(TE_KEY);
      if (!raw) return null;
      const s = JSON.parse(raw);
      if (!s || !s.savedAt || (Date.now() - s.savedAt) > TE_MAX_AGE_MS) { window.localStorage.removeItem(TE_KEY); return null; }
      return s;
    } catch { return null; }
  });
  const [testDate, setTestDate] = useState(() => (saved && saved.testDate) || new Date().toISOString().split('T')[0]);
  const [selectedTests, setSelectedTests] = useState(() => (saved && Array.isArray(saved.selectedTests)) ? saved.selectedTests : []);
  const [useKg, setUseKg] = useState(() => (saved && typeof saved.useKg === 'boolean') ? saved.useKg : false);
  const [athleteRows, setAthleteRows] = useState(() => (saved && Array.isArray(saved.athleteRows)) ? saved.athleteRows : []);
  const [submittedResults, setSubmittedResults] = useState([]);
  const [submitting, setSubmitting] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  const [entryMode, setEntryMode] = useState(() => (saved && saved.entryMode) || 'athlete');
  const [clubName, setClubName] = useState(() => (saved && saved.clubName) || '');
  const [clubGroup, setClubGroup] = useState(() => (saved && saved.clubGroup) || '');
  const [restored, setRestored] = useState(() => !!(saved && Array.isArray(saved.athleteRows) && saved.athleteRows.length > 0));

  // One-time cleanup of the old persistence key.
  useEffect(() => { try { window.localStorage.removeItem('ws_testentry_state_v1'); } catch {} }, []);

  // Autosave on any change to the roster/setup.
  useEffect(() => {
    try {
      if (selectedTests.length === 0 && athleteRows.length === 0) { window.localStorage.removeItem(TE_KEY); return; }
      window.localStorage.setItem(TE_KEY, JSON.stringify({ testDate, entryMode, clubName, clubGroup, selectedTests, useKg, athleteRows, savedAt: Date.now() }));
    } catch {}
  }, [testDate, entryMode, clubName, clubGroup, selectedTests, useKg, athleteRows]);

  const clearSaved = () => { try { window.localStorage.removeItem(TE_KEY); } catch {} };

  const clearAll = () => {
    if (athleteRows.length === 0 && selectedTests.length === 0) return;
    if (!window.confirm('Clear all selected tests and athletes?')) return;
    setSelectedTests([]);
    setAthleteRows([]);
    setUseKg(false);
    setRestored(false);
    clearSaved();
  };

  const testSet = getTestsForType(entryMode);
  const anyStrength = selectedTests.some(tid => { const t = getTestById(tid); return t && t.allow_kg; });
  // Reps box next to a lift weight is opt-in (off by default) — only used when estimating a 1RM off a rep max.
  const [repEst, setRepEst] = useState(false);
  const anyEstimable = selectedTests.some(tid => isEstimableStrength(getTestById(tid)));
  const showRepsFor = (t) => repEst && isEstimableStrength(t);
  const colWidthFor = (t) => isMultiRepTest(t) ? 360 : ((t && t.feet_inches) ? 130 : (t && t.row_time) ? 120 : showRepsFor(t) ? 150 : 100);
  // One shared grid template for the header and every row so labels always sit directly above their inputs.
  const entryCols = selectedTests.map(tid => colWidthFor(getTestById(tid)));
  const entryGrid = '120px ' + entryCols.map(w => 'minmax(' + w + 'px, 1fr)').join(' ') + ' 32px';
  const entryMinW = 120 + 32 + entryCols.reduce((a, b) => a + b, 0) + 8 * (entryCols.length + 1);
  const initValForTest = (tid) => { const t = getTestById(tid); if (isMultiRepTest(t)) return Array(getMultiRepCount(t)).fill(''); return ''; };
  // Functional setState updaters so rapid voice-driven calls (multiple athletes in one
  // breath) don't clobber each other via stale closures.
  const toggleTest = (testId) => {
    const isRemoving = selectedTests.includes(testId);
    // Guard against an accidental tap (e.g. while scrolling) wiping data: if the
    // test being removed already has values entered, confirm first.
    if (isRemoving) {
      const hasData = athleteRows.some(row => {
        const v = row.values[testId];
        if (Array.isArray(v)) return v.some(x => x !== '' && x != null);
        return v !== '' && v != null && v !== undefined;
      });
      if (hasData) {
        const t = getTestById(testId);
        if (!window.confirm(`Remove ${t ? t.name : 'this test'}? Values already entered for it will be cleared.`)) return;
      }
    }
    setSelectedTests(prev => {
      const isAdding = !prev.includes(testId);
      setAthleteRows(rows => rows.map(row => {
        const nv = { ...row.values };
        if (isAdding) nv[testId] = initValForTest(testId);
        else delete nv[testId];
        return { ...row, values: nv };
      }));
      return isAdding ? [...prev, testId] : prev.filter(t => t !== testId);
    });
  };
  // Club rosters (e.g. a softball club training block): pick a club + age group and
  // load every athlete on that roster at once.
  const clubList = [...new Set(athletes.filter(a => a.type === 'club' && a.club).map(a => a.club))].sort();
  const clubGroups = clubName ? [...new Set(athletes.filter(a => a.type === 'club' && a.club === clubName && a.club_group).map(a => a.club_group))].sort() : [];
  const clubRoster = (clubName && clubGroup) ? athletes.filter(a => a.type === 'club' && a.club === clubName && a.club_group === clubGroup).sort((x, y) => (x.first_name + ' ' + x.last_name).localeCompare(y.first_name + ' ' + y.last_name)) : [];
  const switchMode = (mode) => { setEntryMode(mode); setSelectedTests([]); setAthleteRows([]); if (mode === 'club') { setClubName(clubList[0] || ''); setClubGroup(''); } };
  const addAthleteRow = (athleteId) => {
    if (!athleteId) return;
    setAthleteRows(prev => {
      if (prev.find(r => r.athleteId === athleteId)) return prev;
      const values = {};
      selectedTests.forEach(tid => { values[tid] = initValForTest(tid); });
      return [...prev, { athleteId, values, reps: {} }];
    });
  };
  const removeAthleteRow = (index) => setAthleteRows(athleteRows.filter((_, i) => i !== index));
  const loadClubRoster = () => { clubRoster.forEach(a => addAthleteRow(a.id)); };
  // Last-second sign-up: create a new club athlete in the selected group and drop
  // them straight into the entry grid, no trip to the Athletes page.
  const [clubAddF, setClubAddF] = useState('');
  const [clubAddL, setClubAddL] = useState('');
  const quickAddClub = async () => {
    if (!clubAddF.trim() || !clubName || !clubGroup) return;
    const created = await addAthlete({ firstName: clubAddF.trim(), lastName: clubAddL.trim(), gender: 'Female', type: 'club', club: clubName, club_group: clubGroup });
    if (created) { addAthleteRow(created.id); setClubAddF(''); setClubAddL(''); }
  };
  const updateValue = (rowIndex, testId, value) => { const nr = [...athleteRows]; nr[rowIndex] = { ...nr[rowIndex], values: { ...nr[rowIndex].values, [testId]: value } }; setAthleteRows(nr); };
  // Reps entered next to a strength weight → Epley estimate on submit.
  const updateLiftReps = (rowIndex, testId, value) => { const nr = [...athleteRows]; nr[rowIndex] = { ...nr[rowIndex], reps: { ...(nr[rowIndex].reps || {}), [testId]: value } }; setAthleteRows(nr); };
  const updateRepValue = (rowIndex, testId, repIdx, value) => {
    const nr = [...athleteRows];
    const cur = Array.isArray(nr[rowIndex].values[testId]) ? [...nr[rowIndex].values[testId]] : [];
    cur[repIdx] = value;
    nr[rowIndex] = { ...nr[rowIndex], values: { ...nr[rowIndex].values, [testId]: cur } };
    setAthleteRows(nr);
  };
  const usedAthleteIds = athleteRows.map(r => r.athleteId);
  const startNextGroup = () => { setAthleteRows([]); setSubmittedResults([]); setShowSummary(false); setRestored(false); clearSaved(); };

  const handleSubmit = async () => {
    if (selectedTests.length === 0 || !testDate) { alert('Please select at least one test and a date'); return; }
    const toLog = [];
    let multiRepIncomplete = false;
    athleteRows.forEach(row => {
      selectedTests.forEach(testId => {
        const val = row.values[testId];
        const testDef = getTestById(testId);
        if (isMultiRepTest(testDef)) {
          const expected = getMultiRepCount(testDef);
          const arr = Array.isArray(val) ? val : [];
          const filled = arr.filter(x => x !== '' && x !== undefined && x !== null && !isNaN(parseFloat(x)));
          if (filled.length === 0) return;
          if (filled.length !== expected) { multiRepIncomplete = true; return; }
          const reps = arr.map(x => parseFloat(x));
          const stats = computeRsaStats(reps);
          if (!stats) return;
          toLog.push({
            athleteId: row.athleteId, testId, testDate,
            rawValue: stats.avg, convertedValue: stats.avg,
            unit: testDef.unit || 'sec',
            reps, bestTime: stats.best, avgTime: stats.avg, dropOffPct: stats.drop,
          });
          return;
        }
        if (val === '' || val === undefined) return;
        let raw = parseFloat(val); let cv = raw;
        if (testDef.allow_kg && useKg) { cv = Math.round(raw * 2.205); }
        if (testDef.convert_formula) cv = applyConversion(testDef, raw);
        // Strength lift with reps entered → Epley estimated 1RM (2+ reps).
        const repsIn = row.reps ? row.reps[testId] : '';
        const repN = Math.round(parseFloat(repsIn));
        if (showRepsFor(testDef) && Number.isFinite(repN) && repN >= 2) {
          const weightLbs = cv; // cv already kg→lbs converted if needed
          const e = estimateOneRepMax({ liftName: testDef.name, weight: weightLbs, reps: repN });
          if (e.ok && e.postable && e.oneRepMax) {
            toLog.push({ athleteId: row.athleteId, testId, testDate, rawValue: weightLbs, convertedValue: e.oneRepMax, unit: 'lbs', estimated: true, estReps: repN });
          }
          // reps >= 2 on a strength lift: post the estimate, or (over 10 reps)
          // nothing at all. Never post the raw weight as a "max".
          return;
        }
        toLog.push({ athleteId: row.athleteId, testId, testDate, rawValue: raw, convertedValue: cv, unit: testDef.allow_kg && useKg ? 'kg' : testDef.unit });
      });
    });
    if (multiRepIncomplete) { alert('All 6 reps are required for the RSA Shuttle. Fill every box or leave them all empty.'); return; }
    if (toLog.length === 0) { alert('Please enter at least one value'); return; }
    setSubmitting(true);
    const logged = await logResults(toLog);
    setSubmitting(false);
    // Some inserts failed: keep everything on screen (and in autosave) so nothing is
    // lost, and tell the coach plainly instead of pretending it all saved.
    const failedCount = toLog.length - logged.length;
    if (failedCount > 0) {
      alert(`⚠️ ${failedCount} of ${toLog.length} did NOT save (backend hiccup). Your entries are still right here — just press Submit again to retry. The ones that already saved won't be duplicated.`);
      return;
    }
    setSubmittedResults(logged.map(r => { const a = athletes.find(x => x.id === r.athlete_id); const t = getTestById(r.test_id); return { athlete: (a ? a.first_name + ' ' + a.last_name : 'Unknown'), test: t ? t.name : r.test_id, value: r.converted_value, rawValue: r.raw_value, testDef: t, unit: t ? (t.display_unit || t.unit) : '', isPR: r.is_pr }; }));
    setShowSummary(true);
    // Everything saved: clear this group's athletes now (screen + autosave), so leaving
    // Test Entry and coming back, or starting the next group, never brings them back.
    // The selected tests and date stay for the next group.
    setAthleteRows([]); setRestored(false);
  };

  const iStyle = { padding: '12px 16px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 8, color: '#fff', fontSize: 16 };

  if (showSummary) {
    const prCount = submittedResults.filter(r => r.isPR).length;
    // Group the session's results by test, then rank each best→worst so each
    // test gets its own shareable leaderboard (fastest at the top).
    const byTest = {};
    submittedResults.forEach(r => {
      const key = r.testDef ? r.testDef.id : r.test;
      if (!byTest[key]) byTest[key] = { testDef: r.testDef, testName: r.test, items: [] };
      byTest[key].items.push(r);
    });
    const valueText = (r) => formatResultWithUnit(r.testDef, r.value);
    const groups = Object.values(byTest).map(g => {
      const dir = g.testDef ? g.testDef.direction : 'higher';
      const ranked = [...g.items].sort((a, b) => dir === 'lower' ? a.value - b.value : b.value - a.value);
      return { ...g, ranked };
    });
    const dateText = new Date(String(testDate).slice(0, 10) + 'T00:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    const shareLeaderboard = (g) => {
      exportSessionLeaderboardImage({
        testName: g.testName,
        dateText,
        rows: g.ranked.map(r => ({ name: r.athlete, valueText: valueText(r), isPR: r.isPR })),
      });
    };

    return (
      <div>
        <h1 style={{ fontFamily: "'Archivo Black', sans-serif", fontSize: 32, marginBottom: 8 }}>Session Logged</h1>
        <p style={{ color: '#888', marginBottom: 24 }}>{submittedResults.length} result{submittedResults.length !== 1 ? 's' : ''} · {groups.length} test{groups.length !== 1 ? 's' : ''}{prCount > 0 ? ` · 🏆 ${prCount} PR${prCount !== 1 ? 's' : ''}` : ''} · {dateText}</p>

        {groups.map((g, gi) => (
          <div key={gi} style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: 20, border: '1px solid rgba(255,255,255,0.1)', marginBottom: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
              <h2 style={{ margin: 0, fontSize: 20, fontFamily: "'Archivo Black', sans-serif" }}>{g.testName} <span style={{ fontSize: 13, color: '#888', fontFamily: 'inherit', fontWeight: 400 }}>· {g.ranked.length}</span></h2>
              <button onClick={() => shareLeaderboard(g)} style={{ padding: '10px 18px', background: 'linear-gradient(135deg, #ffd700 0%, #e0a800 100%)', border: 'none', borderRadius: 8, color: '#0a1628', fontWeight: 800, fontSize: 14, cursor: 'pointer', letterSpacing: 0.5 }}>📸 Share Leaderboard</button>
            </div>
            {g.ranked.map((r, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '9px 12px', margin: '3px 0', borderRadius: 8, background: r.isPR ? 'rgba(255,215,0,0.1)' : (i % 2 === 0 ? 'rgba(255,255,255,0.02)' : 'transparent'), borderLeft: r.isPR ? '3px solid #ffd700' : '3px solid transparent' }}>
                <span style={{ width: 26, textAlign: 'center', fontWeight: 800, fontSize: 15, color: r.isPR ? '#ffd700' : '#6b7a8d', fontFamily: "'Archivo Black', sans-serif" }}>{i + 1}</span>
                <span style={{ flex: 1, fontWeight: 700, fontSize: 16, color: r.isPR ? '#ffd700' : '#e8e8e8' }}>{r.athlete}</span>
                <span style={{ fontWeight: 800, fontSize: 17, color: r.isPR ? '#ffd700' : '#00d4ff' }}>{r.isPR ? '🏆 ' : ''}{valueText(r)}</span>
              </div>
            ))}
          </div>
        ))}

        <button onClick={startNextGroup} style={{ width: '100%', padding: '20px 32px', background: 'linear-gradient(135deg, #00d4ff 0%, #0099cc 100%)', border: 'none', borderRadius: 12, color: '#0a1628', fontSize: 20, fontWeight: 800, cursor: 'pointer', textTransform: 'uppercase', letterSpacing: 2, marginTop: 8 }}>+ Start Next Group</button>
        <p style={{ textAlign: 'center', marginTop: 12, color: '#555', fontSize: 13 }}>Need to fix an entry? Go to Athletes tab to edit or delete results.</p>
      </div>
    );
  }

  const hasSessionState = selectedTests.length > 0 || athleteRows.length > 0;

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap', marginBottom: 8 }}>
        <div>
          <h1 style={{ fontFamily: "'Archivo Black', sans-serif", fontSize: 32, marginBottom: 8 }}>Test Entry</h1>
          <p style={{ color: '#888', marginBottom: 0 }}>Select your tests, add athletes, enter results</p>
        </div>
        {hasSessionState && (
          <button onClick={clearAll} title="Wipe current selections and athletes" style={{ padding: '10px 18px', background: 'rgba(255,100,100,0.12)', border: '1px solid rgba(255,100,100,0.3)', borderRadius: 6, color: '#ff8a8a', cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>Clear All</button>
        )}
      </div>
      {restored && hasSessionState && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', background: 'rgba(0,212,255,0.08)', border: '1px solid rgba(0,212,255,0.3)', borderRadius: 8, padding: '10px 14px', marginTop: 14 }}>
          <span style={{ fontSize: 13, color: '#00d4ff' }}>↩︎ Picked up where you left off — {athleteRows.length} {entryMode === 'adult' ? 'client' : 'athlete'}{athleteRows.length !== 1 ? 's' : ''}, {selectedTests.length} test{selectedTests.length !== 1 ? 's' : ''}. Not this group? <strong>Clear All</strong>.</span>
          <button onClick={() => setRestored(false)} style={{ padding: '6px 12px', background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.15)', borderRadius: 6, color: '#aaa', cursor: 'pointer', fontSize: 12 }}>Dismiss</button>
        </div>
      )}
      <div style={{ height: 24 }} />
      <div style={{ display: 'flex', gap: 8, marginBottom: 24 }}>
        <button onClick={() => switchMode('athlete')} style={{ padding: '10px 24px', background: entryMode === 'athlete' ? 'linear-gradient(135deg, #00d4ff 0%, #0099cc 100%)' : 'rgba(255,255,255,0.05)', border: 'none', borderRadius: 8, color: entryMode === 'athlete' ? '#0a1628' : '#aaa', fontWeight: entryMode === 'athlete' ? 700 : 500, cursor: 'pointer', fontSize: 14 }}>Youth Athletes</button>
        <button onClick={() => switchMode('adult')} style={{ padding: '10px 24px', background: entryMode === 'adult' ? 'linear-gradient(135deg, #FFA500 0%, #cc8400 100%)' : 'rgba(255,255,255,0.05)', border: 'none', borderRadius: 8, color: entryMode === 'adult' ? '#0a1628' : '#aaa', fontWeight: entryMode === 'adult' ? 700 : 500, cursor: 'pointer', fontSize: 14 }}>Adult Clients</button>
        {clubList.length > 0 && <button onClick={() => switchMode('club')} style={{ padding: '10px 24px', background: entryMode === 'club' ? 'linear-gradient(135deg, #8b5cf6 0%, #6d28d9 100%)' : 'rgba(255,255,255,0.05)', border: 'none', borderRadius: 8, color: entryMode === 'club' ? '#fff' : '#aaa', fontWeight: entryMode === 'club' ? 700 : 500, cursor: 'pointer', fontSize: 14 }}>🥎 Club</button>}
      </div>
      {entryMode === 'club' && (
        <div style={{ background: 'rgba(139,92,246,0.06)', borderRadius: 12, padding: 20, marginBottom: 24, border: '1px solid rgba(139,92,246,0.3)' }}>
          <h3 style={{ margin: '0 0 14px 0', color: '#a78bfa', fontSize: 14, textTransform: 'uppercase', letterSpacing: 2 }}>Club Roster</h3>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
            <select value={clubName} onChange={(e) => { setClubName(e.target.value); setClubGroup(''); }} style={{ ...iStyle, fontSize: 14 }}>
              {clubList.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
            {clubGroups.map(g => (<button key={g} onClick={() => setClubGroup(g)} style={{ padding: '10px 18px', background: clubGroup === g ? 'linear-gradient(135deg, #8b5cf6 0%, #6d28d9 100%)' : 'rgba(255,255,255,0.05)', border: clubGroup === g ? 'none' : '1px solid rgba(255,255,255,0.15)', borderRadius: 8, color: clubGroup === g ? '#fff' : '#aaa', fontWeight: clubGroup === g ? 700 : 500, cursor: 'pointer', fontSize: 14 }}>{g}</button>))}
            {clubGroup && <button onClick={loadClubRoster} disabled={clubRoster.length > 0 && clubRoster.every(a => usedAthleteIds.includes(a.id))} style={{ padding: '10px 20px', background: (clubRoster.length > 0 && clubRoster.every(a => usedAthleteIds.includes(a.id))) ? 'rgba(255,255,255,0.08)' : 'linear-gradient(135deg, #00ff88 0%, #00cc6a 100%)', border: 'none', borderRadius: 8, color: (clubRoster.length > 0 && clubRoster.every(a => usedAthleteIds.includes(a.id))) ? '#667' : '#0a1628', fontWeight: 700, cursor: 'pointer', fontSize: 14 }}>{(clubRoster.length > 0 && clubRoster.every(a => usedAthleteIds.includes(a.id))) ? `✓ ${clubRoster.length} loaded` : `+ Add all ${clubRoster.length} ${clubGroup} girls`}</button>}
          </div>
          {clubGroup && (
            <div style={{ marginTop: 14, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ fontSize: 12, color: '#8ea3bc' }}>Last-second add to <b style={{ color: '#a78bfa' }}>{clubGroup}</b>:</span>
              <input value={clubAddF} onChange={(e) => setClubAddF(e.target.value)} placeholder="First" style={{ ...iStyle, width: 120, fontSize: 14, padding: '9px 12px' }} />
              <input value={clubAddL} onChange={(e) => setClubAddL(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') quickAddClub(); }} placeholder="Last" style={{ ...iStyle, width: 120, fontSize: 14, padding: '9px 12px' }} />
              <button onClick={quickAddClub} disabled={!clubAddF.trim()} style={{ padding: '9px 18px', background: clubAddF.trim() ? 'linear-gradient(135deg, #00ff88 0%, #00cc6a 100%)' : 'rgba(255,255,255,0.08)', border: 'none', borderRadius: 8, color: clubAddF.trim() ? '#0a1628' : '#667', fontWeight: 700, cursor: 'pointer', fontSize: 14 }}>+ Add girl</button>
            </div>
          )}
          {athleteRows.length > 0 && <div style={{ marginTop: 12, fontSize: 13, color: '#a78bfa' }}>{athleteRows.length} loaded. Now pick your tests below.</div>}
        </div>
      )}
      <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: 24, marginBottom: 24, border: `1px solid ${entryMode === 'adult' ? 'rgba(255,165,0,0.2)' : 'rgba(255,255,255,0.1)'}` }}>
        <h3 style={{ margin: '0 0 16px 0', color: entryMode === 'adult' ? '#FFA500' : '#00d4ff', fontSize: 14, textTransform: 'uppercase', letterSpacing: 2 }}>Session Setup</h3>
        <div style={{ marginBottom: 16 }}><label style={{ display: 'block', marginBottom: 8, fontSize: 14, color: '#aaa' }}>Test Date</label><input type="date" value={testDate} onChange={(e) => setTestDate(e.target.value)} style={{ ...iStyle, width: 220 }} /></div>
        <label style={{ display: 'block', marginBottom: 12, fontSize: 14, color: '#aaa' }}>Select Tests</label>
        {Object.entries(testSet).map(([catLabel, tests]) => (
          <div key={catLabel} style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 12, color: entryMode === 'adult' ? '#FFA500' : '#00d4ff', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 8 }}>{catLabel}</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {tests.map(t => { const active = selectedTests.includes(t.id); const activeBg = entryMode === 'adult' ? 'linear-gradient(135deg, #FFA500 0%, #cc8400 100%)' : 'linear-gradient(135deg, #00d4ff 0%, #0099cc 100%)'; return <button key={t.id} onClick={() => toggleTest(t.id)} style={{ padding: '8px 16px', background: active ? activeBg : 'rgba(255,255,255,0.05)', border: active ? 'none' : '1px solid rgba(255,255,255,0.15)', borderRadius: 6, color: active ? '#0a1628' : '#aaa', fontWeight: active ? 700 : 400, cursor: 'pointer', fontSize: 13 }}>{t.name}</button>; })}
            </div>
          </div>
        ))}
        {anyStrength && (<div style={{ marginTop: 16 }}><label style={{ display: 'block', marginBottom: 8, fontSize: 14, color: '#aaa' }}>Strength Unit <span style={{ color: '#555', fontSize: 12 }}>(always stored as lbs)</span></label><div style={{ display: 'flex', gap: 8, width: 200 }}><button onClick={() => setUseKg(false)} style={{ flex: 1, padding: '10px', background: !useKg ? '#00d4ff' : 'rgba(255,255,255,0.1)', border: 'none', borderRadius: 8, color: !useKg ? '#0a1628' : '#fff', fontWeight: 600, cursor: 'pointer' }}>LBS</button><button onClick={() => setUseKg(true)} style={{ flex: 1, padding: '10px', background: useKg ? '#00d4ff' : 'rgba(255,255,255,0.1)', border: 'none', borderRadius: 8, color: useKg ? '#0a1628' : '#fff', fontWeight: 600, cursor: 'pointer' }}>KG</button></div>{useKg && <div style={{ marginTop: 8, fontSize: 12, color: '#00d4ff' }}>Entering in kg — auto-converts to lbs on save</div>}</div>)}
        {anyEstimable && (<div style={{ marginTop: 16 }}><button onClick={() => setRepEst(!repEst)} style={{ padding: '10px 16px', background: repEst ? 'rgba(255,165,0,0.2)' : 'rgba(255,255,255,0.05)', border: repEst ? '1px solid #FFA500' : '1px solid rgba(255,255,255,0.15)', borderRadius: 8, color: repEst ? '#FFA500' : '#aaa', fontWeight: 600, cursor: 'pointer', fontSize: 13 }}>{repEst ? '✓ Estimating 1RM from reps' : '+ Estimate 1RM from reps'}</button>{repEst && <div style={{ marginTop: 8, fontSize: 12, color: '#888' }}>Enter weight and reps (2–10). Leave reps blank for a tested max.</div>}</div>)}
      </div>
      {selectedTests.length > 0 && (
        <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: 24, marginBottom: 24, border: '1px solid rgba(255,255,255,0.1)' }}>
          <h3 style={{ margin: '0 0 16px 0', color: entryMode === 'adult' ? '#FFA500' : '#00d4ff', fontSize: 14, textTransform: 'uppercase', letterSpacing: 2 }}>Add {entryMode === 'adult' ? 'Clients' : 'Athletes'} & Enter Results</h3>
          {entryMode !== 'club' && (
            <div style={{ marginBottom: 16 }}><AthleteSearchPicker athletes={athletes} value={null} onChange={(id) => { if (id) addAthleteRow(id); }} excludeIds={usedAthleteIds} placeholder={`Type a name, tap to add — keep going...`} filterType={entryMode} rapidAdd /></div>
          )}
          {athleteRows.length > 0 && (
            <div style={{ overflowX: 'auto' }}>
              <div style={{ minWidth: entryMinW }}>
              <div style={{ display: 'grid', gridTemplateColumns: entryGrid, gap: 8, alignItems: 'end', padding: '0 0 8px 0', borderBottom: '1px solid rgba(255,255,255,0.1)', marginBottom: 8 }}>
                <div style={{ minWidth: 0, fontSize: 12, color: entryMode === 'adult' ? '#FFA500' : '#00d4ff', textTransform: 'uppercase', letterSpacing: 1 }}>Name</div>
                {selectedTests.map(tid => { const t = getTestById(tid); const headerUnit = t && t.allow_kg && useKg ? 'kg' : ''; return (<div key={tid} style={{ minWidth: 0, fontSize: 11, color: entryMode === 'adult' ? '#FFA500' : '#00d4ff', textTransform: 'uppercase', letterSpacing: 1, textAlign: 'center' }}>{t ? t.name : tid}{headerUnit && <span style={{ color: '#f0a500', display: 'block', fontSize: 10 }}>{headerUnit}</span>}{isMultiRepTest(t) && <span style={{ display: 'block', fontSize: 9, color: '#888', letterSpacing: 0, textTransform: 'none', marginTop: 2 }}>{getMultiRepCount(t)} reps · all required</span>}{showRepsFor(t) && <span style={{ display: 'block', fontSize: 9, color: '#888', letterSpacing: 0, textTransform: 'none', marginTop: 2 }}>weight × reps → est 1RM</span>}</div>); })}
                <div></div>
              </div>
              {athleteRows.map((row, rowIndex) => {
                const athlete = athletes.find(a => a.id === row.athleteId);
                return (
                  <div key={row.athleteId} style={{ display: 'grid', gridTemplateColumns: entryGrid, gap: 8, alignItems: 'center', padding: '8px 0', borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                    <div style={{ minWidth: 0, overflow: 'hidden' }}><div style={{ fontWeight: 600, fontSize: 14, color: '#e8e8e8', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{athlete ? athlete.first_name : ''}</div><div style={{ fontSize: 11, color: '#666', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{athlete ? athlete.last_name : ''}</div></div>
                    {selectedTests.map(tid => {
                      const t = getTestById(tid); const pr = getPR(row.athleteId, tid); const prR = getPRResult(row.athleteId, tid);
                      const useFtIn = t && t.feet_inches; const isRowTest = t && t.row_time; const isMR = isMultiRepTest(t);
                      const prDisplay = pr !== null ? (t && t.allow_kg && useKg ? Math.round(pr / 2.205) + ' kg' : (prR && t.convert_formula ? formatWithRaw(t, pr, prR.raw_value) : formatResultWithUnit(t, pr))) : null;
                      return (<div key={tid} style={{ minWidth: 0 }}>
                        {isMR ? (() => {
                          const repCount = getMultiRepCount(t);
                          const arr = Array.isArray(row.values[tid]) ? row.values[tid] : Array(repCount).fill('');
                          const numericReps = arr.map(x => parseFloat(x)).filter(v => !isNaN(v) && v > 0);
                          const live = numericReps.length === repCount ? computeRsaStats(numericReps) : null;
                          return (
                            <div>
                              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(' + repCount + ', 1fr)', gap: 4 }}>
                                {Array.from({ length: repCount }).map((_, idx) => (
                                  <input key={idx} type="number" step="0.01" placeholder={'R' + (idx + 1)} value={arr[idx] || ''} onChange={(e) => updateRepValue(rowIndex, tid, idx, e.target.value)} onWheel={preventScrollChange} style={{ width: '100%', padding: '6px 2px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 4, color: '#fff', fontSize: 12, textAlign: 'center' }} />
                                ))}
                              </div>
                              {live ? (
                                <div style={{ marginTop: 4, fontSize: 10, color: '#888', textAlign: 'center' }}>
                                  best <span style={{ color: '#fff', fontWeight: 700 }}>{live.best.toFixed(2)}s</span> · avg <span style={{ color: '#fff', fontWeight: 700 }}>{live.avg.toFixed(2)}s</span> · drop <span style={{ color: dropOffColor(live.drop), fontWeight: 700 }}>{live.drop.toFixed(1)}%</span>
                                </div>
                              ) : (
                                <div style={{ marginTop: 4, fontSize: 10, color: '#555', textAlign: 'center' }}>seconds, e.g. 7.42</div>
                              )}
                            </div>
                          );
                        })() : useFtIn ? <FeetInchesInput value={row.values[tid]} onChange={(val) => updateValue(rowIndex, tid, val)} /> : isRowTest ? <RowTimeInput value={row.values[tid]} onChange={(val) => updateValue(rowIndex, tid, val)} /> : showRepsFor(t) ? (() => {
                          const inpStyle = { padding: '8px 4px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 6, color: '#fff', fontSize: 14, textAlign: 'center' };
                          const repsIn = (row.reps || {})[tid] || '';
                          const wv = parseFloat(row.values[tid]); const rv = Math.round(parseFloat(repsIn));
                          const wLbs = (t.allow_kg && useKg && !isNaN(wv)) ? Math.round(wv * 2.205) : wv;
                          const e = (!isNaN(wLbs) && wLbs > 0 && Number.isFinite(rv) && rv >= 2) ? estimateOneRepMax({ liftName: t.name, weight: wLbs, reps: rv }) : null;
                          return (<div>
                            <div style={{ display: 'flex', gap: 4 }}>
                              <input type="number" step="0.01" placeholder={t.allow_kg && useKg ? 'kg' : 'lb'} value={row.values[tid] || ''} onChange={(e2) => updateValue(rowIndex, tid, e2.target.value)} onWheel={preventScrollChange} style={{ ...inpStyle, flex: 1, minWidth: 0 }} />
                              <input type="number" min="1" max="10" placeholder="reps" value={repsIn} onChange={(e2) => updateLiftReps(rowIndex, tid, e2.target.value)} onWheel={preventScrollChange} style={{ ...inpStyle, width: 48 }} />
                            </div>
                            {e && e.ok && e.oneRepMax && <div style={{ fontSize: 10, color: '#00ff88', textAlign: 'center', marginTop: 3 }}>= {e.oneRepMax} <span style={{ color: '#FFA500' }}>est</span></div>}
                            {Number.isFinite(rv) && rv === 1 && <div style={{ fontSize: 10, color: '#888', textAlign: 'center', marginTop: 3 }}>tested single</div>}
                            {Number.isFinite(rv) && rv > 10 && <div style={{ fontSize: 10, color: '#FFA500', textAlign: 'center', marginTop: 3 }}>volume — no max</div>}
                          </div>);
                        })() : <input type="number" step="0.01" placeholder={t && t.allow_kg && useKg ? 'kg' : (t ? t.unit : 'val')} value={row.values[tid] || ''} onChange={(e) => updateValue(rowIndex, tid, e.target.value)} onWheel={preventScrollChange} style={{ width: '100%', boxSizing: 'border-box', padding: '8px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 6, color: '#fff', fontSize: 14, textAlign: 'center' }} />}
                        {prDisplay !== null && <div style={{ fontSize: 10, color: '#666', textAlign: 'center', marginTop: 2 }}>{isMR ? 'PR avg' : 'PR'}: {prDisplay}</div>}
                      </div>);
                    })}
                    <button onClick={() => removeAthleteRow(rowIndex)} style={{ width: 32, padding: '4px', background: 'rgba(255,100,100,0.15)', border: 'none', borderRadius: 4, color: '#ff6666', cursor: 'pointer', fontSize: 14 }}>×</button>
                  </div>
                );
              })}
              </div>
            </div>
          )}
          {athleteRows.length === 0 && <div style={{ padding: 24, textAlign: 'center', color: '#666' }}>Search and add {entryMode === 'adult' ? 'clients' : 'athletes'} above</div>}
        </div>
      )}
      {selectedTests.length > 0 && athleteRows.length > 0 && (<button onClick={handleSubmit} disabled={submitting} style={{ width: '100%', padding: '20px 32px', background: submitting ? '#555' : 'linear-gradient(135deg, #00ff88 0%, #00cc6a 100%)', border: 'none', borderRadius: 12, color: '#0a1628', fontSize: 20, fontWeight: 800, cursor: submitting ? 'wait' : 'pointer', textTransform: 'uppercase', letterSpacing: 2, boxShadow: '0 4px 20px rgba(0,255,136,0.3)' }}>{submitting ? 'Saving...' : 'Submit All Results'}</button>)}
    </div>
  );
}

/* ===================== COMBINED ATHLETES PAGE ===================== */
function AthletesPage({ athletes, addAthlete, updateAthlete, deleteAthlete, results, getPR, getPRResult, getTestById, getTestsForType, testDefs, deleteResult, updateResult, getAssessment, saveAssessment, focusAthlete, focusTest, referrer, onReturnToReferrer, clearFocusAthlete }) {
  const [selectedAthlete, setSelectedAthlete] = useState(null);
  const [fromReferrer, setFromReferrer] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [editingInfo, setEditingInfo] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterType, setFilterType] = useState('all');
  const [firstName, setFirstName] = useState(''); const [lastName, setLastName] = useState('');
  const [birthday, setBirthday] = useState(''); const [gender, setGender] = useState('Male');
  const [email, setEmail] = useState(''); const [phone, setPhone] = useState('');
  const [status, setStatus] = useState('Active'); const [type, setType] = useState('athlete');
  const [profileTab, setProfileTab] = useState('prs');
  const [selectedTest, setSelectedTest] = useState('');
  const [chartStart, setChartStart] = useState(''); const [chartEnd, setChartEnd] = useState('');
  const [editingResult, setEditingResult] = useState(null);
  const [editDate, setEditDate] = useState(''); const [editValue, setEditValue] = useState('');
  const [historyFilter, setHistoryFilter] = useState('');

  const athlete = athletes.find(a => a.id === selectedAthlete);
  const isAdult = athlete && athlete.type === 'adult';
  const testSet = isAdult ? getTestsForType('adult') : getTestsForType('athlete');
  const athleteResults = selectedAthlete ? results.filter(r => r.athlete_id === selectedAthlete) : [];
  const athleteScore = (!isAdult && selectedAthlete) ? calculateAthleteScore(selectedAthlete, athletes, results) : null;
  const resetForm = () => { setFirstName(''); setLastName(''); setBirthday(''); setGender('Male'); setEmail(''); setPhone(''); setStatus('Active'); setType('athlete'); };
  const handleAdd = (e) => { e.preventDefault(); if (!firstName || !lastName) return; addAthlete({ firstName, lastName, birthday, gender, email, phone, type }); resetForm(); setShowAddForm(false); };
  const startEditInfo = () => { if (!athlete) return; setFirstName(athlete.first_name); setLastName(athlete.last_name); setBirthday(athlete.birthday ? String(athlete.birthday).slice(0, 10) : ''); setGender(athlete.gender || 'Male'); setEmail(athlete.email || ''); setPhone(athlete.phone || ''); setStatus(athlete.status || 'Active'); setType(athlete.type || 'athlete'); setEditingInfo(true); };
  const saveEditInfo = () => { updateAthlete(selectedAthlete, { firstName, lastName, birthday, gender, email, phone, status, type }); setEditingInfo(false); };
  const handleSelectAthlete = (id) => { setSelectedAthlete(id); setEditingInfo(false); setProfileTab('prs'); setSelectedTest(''); setChartStart(''); setChartEnd(''); setEditingResult(null); setHistoryFilter(''); };
  useEffect(() => { if (focusAthlete) { handleSelectAthlete(focusAthlete); if (focusTest) { setProfileTab('progress'); setSelectedTest(focusTest); } setFromReferrer(!!referrer); if (clearFocusAthlete) clearFocusAthlete(); window.scrollTo(0, 0); } }, [focusAthlete]);
  const handleEditResult = (r) => { setEditingResult(r.id); setEditDate(String(r.test_date).slice(0, 10)); setEditValue(String(r.raw_value)); };
  const handleSaveResult = (r) => { updateResult(r.id, { testId: r.test_id, testDate: editDate, rawValue: parseFloat(editValue) }); setEditingResult(null); };
  const filteredAthletes = athletes.filter(a => { const nm = !searchTerm || (a.first_name + ' ' + a.last_name).toLowerCase().includes(searchTerm.toLowerCase()); const tm = filterType === 'all' || (a.type || 'athlete') === filterType; return nm && tm; });
  const iStyle = { padding: '12px 16px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 8, color: '#fff', fontSize: 16 };
  const athleteCount = athletes.filter(a => (a.type || 'athlete') === 'athlete').length;
  const adultCount = athletes.filter(a => a.type === 'adult').length;
  const filteredHistory = historyFilter ? athleteResults.filter(r => r.test_id === historyFilter) : athleteResults;
  const sortedHistory = [...filteredHistory].sort((a, b) => new Date(b.test_date) - new Date(a.test_date));
  const testDef = selectedTest ? getTestById(selectedTest) : null;
  const testResultsAll = selectedTest && selectedAthlete ? athleteResults.filter(r => r.test_id === selectedTest) : [];
  const inChartRange = (testDate) => { const d = String(testDate).slice(0, 10); if (chartStart && d < chartStart) return false; if (chartEnd && d > chartEnd) return false; return true; };
  const chartData = testResultsAll.filter(r => inChartRange(r.test_date)).sort((a, b) => new Date(a.test_date) - new Date(b.test_date)).map(r => ({ date: new Date(String(r.test_date).slice(0, 10) + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }), value: parseFloat(r.converted_value), id: r.id }));
  const fmtDateStr = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const computeRangeStart = (p) => { if (!p.months && !p.days && !p.ytd) return ''; const now = new Date(); let s; if (p.ytd) s = new Date(now.getFullYear(), 0, 1); else if (p.days) { s = new Date(now); s.setDate(s.getDate() - p.days); } else { s = new Date(now); s.setMonth(s.getMonth() - p.months); } return fmtDateStr(s); };
  const applyChartRange = (p) => { setChartStart(computeRangeStart(p)); setChartEnd(''); };
  const isRangeActive = (p) => chartEnd === '' && chartStart === computeRangeStart(p);
  const chartRangePresets = [{ label: 'All time' }, { label: '30 days', days: 30 }, { label: '3 months', months: 3 }, { label: '6 months', months: 6 }, { label: 'This year', ytd: true }];

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24, flexWrap: 'wrap', gap: 16 }}>
        <div><h1 style={{ fontFamily: "'Archivo Black', sans-serif", fontSize: 32, marginBottom: 8 }}>Athletes</h1><p style={{ color: '#888' }}>{athleteCount} athletes · {adultCount} adult clients</p></div>
        <button onClick={() => { setShowAddForm(!showAddForm); resetForm(); setSelectedAthlete(null); }} style={{ padding: '14px 28px', background: 'linear-gradient(135deg, #00d4ff 0%, #0099cc 100%)', border: 'none', borderRadius: 8, color: '#0a1628', fontSize: 16, fontWeight: 700, cursor: 'pointer' }}>+ Add Person</button>
      </div>
      {showAddForm && (
        <form onSubmit={handleAdd} style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: 24, marginBottom: 24, border: '1px solid rgba(0,212,255,0.3)' }}>
          <h3 style={{ margin: '0 0 16px 0', color: '#00d4ff' }}>New Person</h3>
          <div style={{ marginBottom: 20 }}><label style={{ display: 'block', marginBottom: 8, fontSize: 13, color: '#888' }}>Type</label><div style={{ display: 'flex', gap: 8 }}><button type="button" onClick={() => setType('athlete')} style={{ padding: '10px 20px', background: type === 'athlete' ? 'linear-gradient(135deg, #00d4ff 0%, #0099cc 100%)' : 'rgba(255,255,255,0.05)', border: 'none', borderRadius: 8, color: type === 'athlete' ? '#0a1628' : '#aaa', fontWeight: type === 'athlete' ? 700 : 400, cursor: 'pointer', fontSize: 14 }}>Youth Athlete</button><button type="button" onClick={() => setType('adult')} style={{ padding: '10px 20px', background: type === 'adult' ? 'linear-gradient(135deg, #FFA500 0%, #cc8400 100%)' : 'rgba(255,255,255,0.05)', border: 'none', borderRadius: 8, color: type === 'adult' ? '#0a1628' : '#aaa', fontWeight: type === 'adult' ? 700 : 400, cursor: 'pointer', fontSize: 14 }}>Adult Client</button></div></div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 16 }}>
            <input type="text" placeholder="First Name" value={firstName} onChange={(e) => setFirstName(e.target.value)} required style={iStyle} />
            <input type="text" placeholder="Last Name" value={lastName} onChange={(e) => setLastName(e.target.value)} required style={iStyle} />
            <div><label style={{ display: 'block', marginBottom: 4, fontSize: 12, color: '#888' }}>Birthday</label><input type="date" value={birthday} onChange={(e) => setBirthday(e.target.value)} style={{ width: '100%', ...iStyle }} /></div>
            <select value={gender} onChange={(e) => setGender(e.target.value)} style={iStyle}><option>Male</option><option>Female</option></select>
          </div>
          <div style={{ marginTop: 16, display: 'flex', gap: 12 }}><button type="submit" style={{ padding: '12px 32px', background: 'linear-gradient(135deg, #00ff88 0%, #00cc6a 100%)', border: 'none', borderRadius: 8, color: '#0a1628', fontSize: 16, fontWeight: 700, cursor: 'pointer' }}>Add Person</button><button type="button" onClick={() => { setShowAddForm(false); resetForm(); }} style={{ padding: '12px 32px', background: 'rgba(255,255,255,0.1)', border: 'none', borderRadius: 8, color: '#fff', cursor: 'pointer' }}>Cancel</button></div>
        </form>
      )}
      {!selectedAthlete && (<>
        <div style={{ display: 'flex', gap: 12, marginBottom: 24, flexWrap: 'wrap', alignItems: 'center' }}>
          <input type="text" placeholder="Search by name..." value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} style={{ ...iStyle, width: 260 }} />
          <div style={{ display: 'flex', gap: 8 }}>{['all', 'athlete', 'adult'].map(t => (<button key={t} onClick={() => setFilterType(t)} style={{ padding: '10px 16px', background: filterType === t ? 'rgba(0,212,255,0.2)' : 'rgba(255,255,255,0.05)', border: filterType === t ? '1px solid #00d4ff' : '1px solid rgba(255,255,255,0.15)', borderRadius: 6, color: filterType === t ? '#00d4ff' : '#aaa', cursor: 'pointer', fontSize: 13, fontWeight: filterType === t ? 600 : 400 }}>{t === 'all' ? 'All' : t === 'athlete' ? 'Youth' : 'Adults'}</button>))}</div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 16 }}>
          {filteredAthletes.map(a => { const ar = results.filter(r => r.athlete_id === a.id); const prs = ar.filter(r => r.is_pr).length; const age = calculateAge(a.birthday); const isAd = a.type === 'adult'; return (
            <div key={a.id} onClick={() => { setFromReferrer(false); handleSelectAthlete(a.id); }} style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: 20, border: `1px solid ${isAd ? 'rgba(255,165,0,0.15)' : 'rgba(255,255,255,0.1)'}`, cursor: 'pointer' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start' }}><div><div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 2 }}><h3 style={{ margin: 0, fontSize: 18 }}>{a.first_name} {a.last_name}</h3>{isAd && <span style={{ fontSize: 11, background: 'rgba(255,165,0,0.2)', color: '#FFA500', padding: '2px 8px', borderRadius: 10, fontWeight: 600 }}>ADULT</span>}</div><p style={{ margin: '4px 0 0 0', color: '#888', fontSize: 14 }}>{age && (age + ' yrs')}{a.gender && (' · ' + a.gender)}</p></div><span style={{ padding: '4px 10px', background: (a.status === 'Active' || a.status === 'active') ? 'rgba(0,255,136,0.2)' : 'rgba(255,255,255,0.1)', color: (a.status === 'Active' || a.status === 'active') ? '#00ff88' : '#888', borderRadius: 4, fontSize: 12, fontWeight: 600 }}>{a.status}</span></div>
              <div style={{ marginTop: 16, display: 'flex', gap: 24 }}><div><div style={{ fontSize: 24, fontWeight: 700, color: '#00d4ff' }}>{ar.length}</div><div style={{ fontSize: 12, color: '#888' }}>Tests</div></div><div><div style={{ fontSize: 24, fontWeight: 700, color: '#00ff88' }}>{prs}</div><div style={{ fontSize: 12, color: '#888' }}>PRs</div></div></div>
            </div>); })}
        </div>
      </>)}
      {athlete && (<div>
        {fromReferrer && onReturnToReferrer ? (
          <button onClick={() => { setFromReferrer(false); onReturnToReferrer(); }} style={{ padding: '8px 16px', background: 'rgba(0,212,255,0.15)', border: '1px solid rgba(0,212,255,0.3)', borderRadius: 6, color: '#00d4ff', cursor: 'pointer', fontSize: 13, fontWeight: 600, marginBottom: 20 }}>← Back to Recent PRs</button>
        ) : (
          <button onClick={() => { setSelectedAthlete(null); setEditingInfo(false); }} style={{ padding: '8px 16px', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.15)', borderRadius: 6, color: '#aaa', cursor: 'pointer', fontSize: 13, marginBottom: 20 }}>← Back to list</button>
        )}
        <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: 24, marginBottom: 24, border: `1px solid ${isAdult ? 'rgba(255,165,0,0.15)' : 'rgba(255,255,255,0.1)'}` }}>
          {editingInfo ? (<div><h3 style={{ margin: '0 0 16px 0', color: '#00d4ff' }}>Edit Info</h3><div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}><input type="text" placeholder="First Name" value={firstName} onChange={(e) => setFirstName(e.target.value)} style={iStyle} /><input type="text" placeholder="Last Name" value={lastName} onChange={(e) => setLastName(e.target.value)} style={iStyle} /><div><label style={{ display: 'block', marginBottom: 4, fontSize: 12, color: '#888' }}>Birthday</label><input type="date" value={birthday} onChange={(e) => setBirthday(e.target.value)} style={{ width: '100%', ...iStyle }} /></div><select value={gender} onChange={(e) => setGender(e.target.value)} style={iStyle}><option>Male</option><option>Female</option></select><select value={status} onChange={(e) => setStatus(e.target.value)} style={iStyle}><option>Active</option><option>Inactive</option></select><select value={type} onChange={(e) => setType(e.target.value)} style={iStyle}><option value="athlete">Youth Athlete</option><option value="adult">Adult Client</option></select></div><div style={{ marginTop: 16, display: 'flex', gap: 12 }}><button onClick={saveEditInfo} style={{ padding: '10px 24px', background: 'linear-gradient(135deg, #00ff88 0%, #00cc6a 100%)', border: 'none', borderRadius: 8, color: '#0a1628', fontWeight: 700, cursor: 'pointer' }}>Save</button><button onClick={() => setEditingInfo(false)} style={{ padding: '10px 24px', background: 'rgba(255,255,255,0.1)', border: 'none', borderRadius: 8, color: '#fff', cursor: 'pointer' }}>Cancel</button></div></div>
          ) : (<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', flexWrap: 'wrap', gap: 16 }}><div><div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 4 }}><h2 style={{ margin: 0, fontSize: 28, fontFamily: "'Archivo Black', sans-serif" }}>{athlete.first_name} {athlete.last_name}</h2>{isAdult && <span style={{ fontSize: 12, background: 'rgba(255,165,0,0.2)', color: '#FFA500', padding: '3px 10px', borderRadius: 10, fontWeight: 600 }}>ADULT</span>}</div><p style={{ margin: 0, color: '#888', fontSize: 14 }}>{calculateAge(athlete.birthday) && (calculateAge(athlete.birthday) + ' yrs')}{athlete.gender && (' · ' + athlete.gender)}{' · ' + athleteResults.length + ' tests'}{' · ' + athleteResults.filter(r => r.is_pr).length + ' PRs'}</p></div><div style={{ display: 'flex', gap: 8 }}><button onClick={startEditInfo} style={{ padding: '8px 16px', background: 'rgba(0,212,255,0.15)', border: '1px solid rgba(0,212,255,0.3)', borderRadius: 6, color: '#00d4ff', cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>Edit Info</button><button onClick={() => { deleteAthlete(athlete.id, `${athlete.first_name} ${athlete.last_name}`); setSelectedAthlete(null); }} style={{ padding: '8px 16px', background: 'rgba(255,100,100,0.15)', border: '1px solid rgba(255,100,100,0.3)', borderRadius: 6, color: '#ff6666', cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>Delete</button></div></div>)}
        </div>
        <div style={{ display: 'flex', gap: 8, marginBottom: 20, flexWrap: 'wrap' }}>
          {[{ id: 'prs', label: 'Personal Records' }, { id: 'history', label: 'Test History' }, { id: 'progress', label: 'Progress Charts' }, { id: 'assessment', label: '📝 Assessment' }, ...(!isAdult ? [{ id: 'score', label: 'Athlete Score' }] : [])].map(tab => (<button key={tab.id} onClick={() => setProfileTab(tab.id)} style={{ padding: '10px 20px', background: profileTab === tab.id ? (tab.id === 'score' ? 'linear-gradient(135deg, #a855f7 0%, #7c3aed 100%)' : 'linear-gradient(135deg, #00d4ff 0%, #0099cc 100%)') : 'rgba(255,255,255,0.05)', border: 'none', borderRadius: 8, color: profileTab === tab.id ? (tab.id === 'score' ? '#fff' : '#0a1628') : '#aaa', fontWeight: profileTab === tab.id ? 700 : 500, cursor: 'pointer', fontSize: 14 }}>{tab.label}</button>))}
        </div>
        {profileTab === 'prs' && (<div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: 24, border: '1px solid rgba(255,255,255,0.1)' }}><div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 20 }}>{Object.entries(testSet).map(([catLabel, tests]) => (<div key={catLabel}><h4 style={{ color: isAdult ? '#FFA500' : '#00d4ff', fontSize: 12, textTransform: 'uppercase', letterSpacing: 1, marginBottom: 12 }}>{catLabel}</h4>{tests.map(t => {
  const pr = getPR(athlete.id, t.id);
  const prR = getPRResult(athlete.id, t.id);
  if (isMultiRepTest(t)) {
    const rsaResults = athleteResults.filter(r => r.test_id === t.id && Array.isArray(r.reps) && r.reps.length > 0);
    let bestAttempt = null;
    if (rsaResults.length > 0) {
      bestAttempt = rsaResults.reduce((best, r) => {
        const ra = r.avg_time !== null && r.avg_time !== undefined ? parseFloat(r.avg_time) : parseFloat(r.converted_value);
        const ba = best ? (best.avg_time !== null && best.avg_time !== undefined ? parseFloat(best.avg_time) : parseFloat(best.converted_value)) : Infinity;
        return ra < ba ? r : best;
      }, null);
    }
    return (
      <div key={t.id} onClick={() => { setProfileTab('progress'); setSelectedTest(t.id); }} style={{ padding: '10px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 14, cursor: 'pointer' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
          <span style={{ color: '#aaa' }}>{t.name}</span>
          <span style={{ fontWeight: 600, color: pr !== null ? '#00ff88' : '#555' }}>{pr !== null ? formatResultWithUnit(t, pr) + ' avg' : '-'}</span>
        </div>
        {bestAttempt && (() => {
          const reps = (bestAttempt.reps || []).map(x => parseFloat(x));
          const best = bestAttempt.best_time !== null && bestAttempt.best_time !== undefined ? parseFloat(bestAttempt.best_time) : Math.min(...reps);
          const avg = bestAttempt.avg_time !== null && bestAttempt.avg_time !== undefined ? parseFloat(bestAttempt.avg_time) : reps.reduce((s, v) => s + v, 0) / reps.length;
          const drop = bestAttempt.drop_off_pct !== null && bestAttempt.drop_off_pct !== undefined ? parseFloat(bestAttempt.drop_off_pct) : ((avg - best) / best) * 100;
          return (
            <div style={{ marginTop: 6, padding: '8px 10px', background: 'rgba(0,0,0,0.25)', borderRadius: 6, fontSize: 11 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6, color: '#888' }}>
                <span>best <span style={{ color: '#fff', fontWeight: 700 }}>{best.toFixed(2)}s</span></span>
                <span>avg <span style={{ color: '#fff', fontWeight: 700 }}>{avg.toFixed(2)}s</span></span>
                <span>drop <span style={{ color: dropOffColor(drop), fontWeight: 700 }}>{drop.toFixed(1)}%</span></span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: `repeat(${reps.length}, 1fr)`, gap: 3 }}>
                {reps.map((rv, idx) => {
                  const isBest = rv === best;
                  return (
                    <div key={idx} style={{ textAlign: 'center', padding: '4px 2px', background: isBest ? 'rgba(0,255,136,0.15)' : 'rgba(255,255,255,0.04)', borderRadius: 4, color: isBest ? '#00ff88' : '#ddd', fontWeight: isBest ? 700 : 500 }}>
                      <div style={{ fontSize: 9, color: '#666', marginBottom: 1 }}>R{idx + 1}</div>
                      {rv.toFixed(2)}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })()}
      </div>
    );
  }
  return (<div key={t.id} onClick={() => { setProfileTab('progress'); setSelectedTest(t.id); }} style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 14, cursor: 'pointer' }}><span style={{ color: '#aaa' }}>{t.name}</span><span style={{ fontWeight: 600, color: pr !== null ? '#00ff88' : '#555' }}>{pr !== null ? (prR && t.convert_formula ? formatWithRaw(t, pr, prR.raw_value) : formatResultWithUnit(t, pr)) : '-'}</span></div>);
})}</div>))}</div></div>)}
        {profileTab === 'history' && (<div><div style={{ marginBottom: 16 }}><select value={historyFilter} onChange={(e) => setHistoryFilter(e.target.value)} style={{ ...iStyle, width: 260 }}><option value="">All Tests</option>{Object.entries(testSet).map(([catLabel, tests]) => (<optgroup key={catLabel} label={catLabel}>{tests.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>))}</select></div>
          {sortedHistory.length > 0 ? (<div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 12, border: '1px solid rgba(255,255,255,0.1)', overflow: 'hidden' }}>{sortedHistory.map(r => { const t = getTestById(r.test_id); const isEd = editingResult === r.id; return (<div key={r.id} style={{ display: 'flex', alignItems: 'center', padding: '12px 24px', borderBottom: '1px solid rgba(255,255,255,0.05)', gap: 12, flexWrap: 'wrap' }}>{isEd ? (<><input type="date" value={editDate} onChange={(e) => setEditDate(e.target.value)} style={{ padding: '8px 12px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(0,212,255,0.5)', borderRadius: 6, color: '#fff', fontSize: 14 }} /><span style={{ color: '#00d4ff', fontSize: 14, fontWeight: 600 }}>{t?.name || r.test_id}</span><input type="number" step="0.01" value={editValue} onChange={(e) => setEditValue(e.target.value)} onWheel={preventScrollChange} style={{ width: 100, padding: '8px 12px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(0,212,255,0.5)', borderRadius: 6, color: '#fff', fontSize: 14 }} />{t && t.feet_inches && editValue && <span style={{ color: '#888', fontSize: 12 }}>= {formatFeetInches(parseFloat(editValue))}</span>}{t && t.row_time && editValue && <span style={{ color: '#888', fontSize: 12 }}>= {formatRowTime(parseFloat(editValue))}</span>}<button onClick={() => handleSaveResult(r)} style={{ padding: '6px 12px', background: 'rgba(0,255,136,0.3)', border: 'none', borderRadius: 4, color: '#00ff88', cursor: 'pointer', fontSize: 12 }}>Save</button><button onClick={() => setEditingResult(null)} style={{ padding: '6px 12px', background: 'rgba(255,255,255,0.1)', border: 'none', borderRadius: 4, color: '#aaa', cursor: 'pointer', fontSize: 12 }}>Cancel</button></>) : (<><div style={{ width: 100, fontSize: 13, color: '#888' }}>{new Date(r.test_date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</div><div style={{ flex: 1, color: '#00d4ff', fontSize: 14, fontWeight: 600 }}>{t?.name || r.test_id}</div><div style={{ fontWeight: 700, color: r.is_pr ? '#ffd700' : '#00ff88' }}>{t ? (t.convert_formula ? formatWithRaw(t, r.converted_value, r.raw_value) : formatResultWithUnit(t, r.converted_value)) : r.converted_value}{isMultiRepTest(t) ? ' avg' : ''}{r.is_pr && ' 🏆'}</div>{isMultiRepTest(t) ? <span style={{ padding: '6px 12px', color: '#666', fontSize: 11 }}>edit n/a</span> : <button onClick={() => handleEditResult(r)} style={{ padding: '6px 12px', background: 'rgba(255,255,255,0.1)', border: 'none', borderRadius: 4, color: '#aaa', cursor: 'pointer', fontSize: 12 }}>Edit</button>}<button onClick={() => { if (window.confirm('Delete this result?')) deleteResult(r.id); }} style={{ padding: '6px 12px', background: 'rgba(255,100,100,0.2)', border: 'none', borderRadius: 4, color: '#ff6666', cursor: 'pointer', fontSize: 12 }}>Delete</button></>)}</div>); })}</div>) : (<div style={{ textAlign: 'center', padding: 48, color: '#666' }}>No results found.</div>)}</div>)}
        {profileTab === 'progress' && (<div><div style={{ marginBottom: 20 }}><label style={{ display: 'block', marginBottom: 8, fontSize: 14, color: '#aaa' }}>Select Test</label><select value={selectedTest} onChange={(e) => setSelectedTest(e.target.value)} style={{ ...iStyle, width: 280 }}><option value="">Choose a test...</option>{Object.entries(testSet).map(([catLabel, tests]) => (<optgroup key={catLabel} label={catLabel}>{tests.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>))}</select></div>{selectedTest && testDef && (<div style={{ marginBottom: 20, padding: 16, background: 'rgba(255,255,255,0.03)', borderRadius: 12, border: '1px solid rgba(255,255,255,0.08)', display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 16 }}><div><label style={{ display: 'block', marginBottom: 6, fontSize: 13, color: '#aaa' }}>From</label><input type="date" value={chartStart} max={chartEnd || undefined} onChange={(e) => setChartStart(e.target.value)} style={{ padding: '10px 12px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 8, color: '#fff', fontSize: 14, colorScheme: 'dark' }} /></div><div><label style={{ display: 'block', marginBottom: 6, fontSize: 13, color: '#aaa' }}>To</label><input type="date" value={chartEnd} min={chartStart || undefined} onChange={(e) => setChartEnd(e.target.value)} style={{ padding: '10px 12px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 8, color: '#fff', fontSize: 14, colorScheme: 'dark' }} /></div><div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>{chartRangePresets.map(p => { const active = isRangeActive(p); return (<button key={p.label} onClick={() => applyChartRange(p)} style={{ padding: '9px 14px', background: active ? 'linear-gradient(135deg, #00d4ff 0%, #0099cc 100%)' : 'rgba(0,212,255,0.1)', border: '1px solid rgba(0,212,255,0.3)', borderRadius: 8, color: active ? '#0a1628' : '#00d4ff', fontWeight: 700, fontSize: 13, cursor: 'pointer' }}>{p.label}</button>); })}</div></div>)}{chartData.length > 0 && testDef ? (<div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: 24, border: '1px solid rgba(255,255,255,0.1)' }}><div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, flexWrap: 'wrap', gap: 12 }}><h3 style={{ margin: 0, fontSize: 20 }}>{testDef.name} Progress</h3><div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>{getPR(selectedAthlete, selectedTest) !== null && (() => { const prVal = getPR(selectedAthlete, selectedTest); const prR = getPRResult(selectedAthlete, selectedTest); return (<div style={{ padding: '8px 16px', background: 'rgba(0,255,136,0.2)', borderRadius: 8, color: '#00ff88', fontWeight: 700 }}>PR: {prR && testDef.convert_formula ? formatWithRaw(testDef, prVal, prR.raw_value) : formatResultWithUnit(testDef, prVal)}</div>); })()}<button onClick={() => { const prVal = getPR(selectedAthlete, selectedTest); const prR = prVal !== null ? getPRResult(selectedAthlete, selectedTest) : null; const prText = prVal !== null ? ('PR ' + ((prR && testDef.convert_formula) ? formatWithRaw(testDef, prVal, prR.raw_value) : formatResultWithUnit(testDef, prVal))) : ''; const fmtFull = (d) => new Date(String(d).slice(0, 10) + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); const inR = testResultsAll.filter(r => inChartRange(r.test_date)).sort((a, b) => new Date(a.test_date) - new Date(b.test_date)); const rangeText = inR.length ? (fmtFull(inR[0].test_date) + ' – ' + fmtFull(inR[inR.length - 1].test_date)) : ''; exportProgressShareImage({ athleteName: athlete.first_name + ' ' + athlete.last_name, testName: testDef.name, prText, data: chartData, direction: testDef.direction, testDef, rangeText }); }} style={{ padding: '10px 18px', background: 'linear-gradient(135deg, #00d4ff 0%, #0099cc 100%)', border: 'none', borderRadius: 8, color: '#0a1628', fontWeight: 700, fontSize: 14, cursor: 'pointer' }}>📸 Share Image</button></div></div><SimpleChart data={chartData} direction={testDef.direction} testDef={testDef} onPointClick={() => { setProfileTab('history'); setHistoryFilter(selectedTest); }} /><div style={{ fontSize: 13, color: '#666', marginTop: 4 }}>Showing {chartData.length} of {testResultsAll.length} results · click a point to view/edit</div></div>) : selectedTest ? (<div style={{ textAlign: 'center', padding: 48, color: '#666' }}>{testResultsAll.length > 0 ? 'No results in this date range — adjust the dates or pick “All time” above.' : ('No data yet for ' + (testDef ? testDef.name : 'this test'))}</div>) : (<div style={{ textAlign: 'center', padding: 48, color: '#666' }}>Select a test above to view progress</div>)}</div>)}
        {profileTab === 'assessment' && (<AssessmentEditor athleteId={selectedAthlete} getAssessment={getAssessment} saveAssessment={saveAssessment} />)}
        {profileTab === 'score' && !isAdult && (<div style={{ background: 'rgba(168,85,247,0.06)', borderRadius: 12, padding: 24, border: '1px solid rgba(168,85,247,0.25)' }}>{athleteScore ? (<><div style={{ display: 'flex', alignItems: 'center', gap: 32, marginBottom: 28, flexWrap: 'wrap' }}><div style={{ textAlign: 'center' }}><div style={{ fontSize: 80, fontWeight: 900, fontFamily: "'Archivo Black', sans-serif", color: scoreLabel(athleteScore.score).color, lineHeight: 1 }}>{athleteScore.score}</div><div style={{ fontSize: 13, color: scoreLabel(athleteScore.score).color, fontWeight: 700, letterSpacing: 2, textTransform: 'uppercase', marginTop: 4 }}>{scoreLabel(athleteScore.score).label}</div></div><div style={{ flex: 1, minWidth: 200 }}><div style={{ fontSize: 13, color: '#888', marginBottom: 8 }}>{athleteScore.testsUsed} of {athleteScore.totalTests} tests scored · compared against {athletes.filter(a => (a.type || 'athlete') === 'athlete').length} youth athletes</div><div style={{ fontSize: 12, color: '#666', lineHeight: 1.6 }}>Score = percentile rank · 50 = gym average · 90+ = elite</div></div></div><div style={{ marginBottom: 28 }}><div style={{ height: 12, background: 'rgba(255,255,255,0.08)', borderRadius: 6, overflow: 'hidden', position: 'relative' }}><div style={{ height: '100%', width: `${athleteScore.score}%`, background: `linear-gradient(90deg, #7c3aed, ${scoreLabel(athleteScore.score).color})`, borderRadius: 6 }} /></div><div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: '#555', marginTop: 4 }}><span>1st %ile</span><span>25th</span><span>50th avg</span><span>75th</span><span>99th</span></div></div><div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 10 }}>{athleteScore.breakdown.map(item => { const sl = scoreLabel(item.tScore); const displayVal = item.testId === 'max_velocity' ? item.best.toFixed(1) + ' MPH' : item.unit ? item.best.toFixed(item.unit === 'sec' ? 2 : (item.unit === 'in' ? 1 : 0)) + ' ' + item.unit : item.best.toFixed(2); return (<div key={item.testId} style={{ background: 'rgba(0,0,0,0.2)', borderRadius: 8, padding: '12px 14px', border: `1px solid ${sl.color}30` }}><div style={{ fontSize: 11, color: '#888', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 6 }}>{item.label}</div><div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}><span style={{ fontSize: 22, fontWeight: 800, color: sl.color }}>{item.tScore}</span><span style={{ fontSize: 12, color: '#666' }}>{displayVal}</span></div><div style={{ height: 3, background: 'rgba(255,255,255,0.06)', borderRadius: 2, marginTop: 8, overflow: 'hidden' }}><div style={{ height: '100%', width: `${item.tScore}%`, background: sl.color, borderRadius: 2 }} /></div></div>); })}{TSA_TEST_IDS.filter(t => !athleteScore.breakdown.find(b => b.testId === t.id)).map(t => (<div key={t.id} style={{ background: 'rgba(0,0,0,0.1)', borderRadius: 8, padding: '12px 14px', border: '1px solid rgba(255,255,255,0.05)', opacity: 0.5 }}><div style={{ fontSize: 11, color: '#555', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 6 }}>{t.label}</div><div style={{ fontSize: 13, color: '#444' }}>No data</div></div>))}</div></>) : (<div style={{ textAlign: 'center', padding: 32, color: '#666' }}><p style={{ fontSize: 16, marginBottom: 8 }}>Not enough data to calculate an Athlete Score.</p><p style={{ fontSize: 13 }}>Needs at least one result in 1 of the 7 scored tests.</p></div>)}</div>)}
      </div>)}
      {!selectedAthlete && !showAddForm && filteredAthletes.length === 0 && (<div style={{ textAlign: 'center', padding: 48, color: '#666' }}>No athletes found matching your search.</div>)}
    </div>
  );
}

/* ===================== ASSESSMENT EDITOR (shared) ===================== */
function AssessmentEditor({ athleteId, getAssessment, saveAssessment }) {
  const existing = getAssessment(athleteId);
  const [school, setSchool] = useState('');
  const [howHeard, setHowHeard] = useState('');
  const [sports, setSports] = useState('');
  const [goals, setGoals] = useState('');
  const [trainingHistory, setTrainingHistory] = useState('');
  const [injuryHistory, setInjuryHistory] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    setSchool(existing?.school || '');
    setHowHeard(existing?.how_heard || '');
    setSports(existing?.sports || '');
    setGoals(existing?.goals || '');
    setTrainingHistory(existing?.training_history || '');
    setInjuryHistory(existing?.injury_history || '');
    setNotes(existing?.notes || '');
    setDirty(false);
  }, [athleteId, existing?.id, existing?.updated_at]);

  const handleSave = async () => {
    setSaving(true);
    await saveAssessment(athleteId, { school, how_heard: howHeard, sports, goals, training_history: trainingHistory, injury_history: injuryHistory, notes });
    setSaving(false);
    setDirty(false);
  };

  const taStyle = { width: '100%', minHeight: 110, padding: '12px 14px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 8, color: '#fff', fontSize: 14, lineHeight: 1.5, fontFamily: "'Archivo', 'Helvetica Neue', sans-serif", resize: 'vertical' };
  const labelStyle = { display: 'block', marginBottom: 8, fontSize: 12, color: '#00d4ff', textTransform: 'uppercase', letterSpacing: 1, fontWeight: 600 };

  const handleChange = (setter) => (e) => { setter(e.target.value); setDirty(true); };
  const lastUpdated = existing?.updated_at ? new Date(existing.updated_at).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : null;

  return (
    <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: 24, border: '1px solid rgba(255,255,255,0.1)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, flexWrap: 'wrap', gap: 12 }}>
        <h3 style={{ margin: 0, fontSize: 20 }}>Assessment</h3>
        {lastUpdated && <span style={{ fontSize: 12, color: '#888' }}>Last updated {lastUpdated}</span>}
      </div>
      <div style={{ display: 'grid', gap: 18 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 18 }}>
          <div>
            <label style={labelStyle}>School</label>
            <input value={school} onChange={handleChange(setSchool)} placeholder="What school do they go to?" style={{ ...taStyle, minHeight: 0 }} />
          </div>
          <div>
            <label style={labelStyle}>How They Heard About Us</label>
            <input value={howHeard} onChange={handleChange(setHowHeard)} placeholder="Referral, Instagram, walk-in, friend..." style={{ ...taStyle, minHeight: 0 }} />
          </div>
        </div>
        <div>
          <label style={labelStyle}>Sports</label>
          <input value={sports} onChange={handleChange(setSports)} placeholder="Sports they play (e.g. Baseball, Football)..." style={{ ...taStyle, minHeight: 0 }} />
        </div>
        <div>
          <label style={labelStyle}>Goals</label>
          <textarea value={goals} onChange={handleChange(setGoals)} placeholder="What does this athlete want to accomplish? Short and long term goals..." style={taStyle} />
        </div>
        <div>
          <label style={labelStyle}>Training History</label>
          <textarea value={trainingHistory} onChange={handleChange(setTrainingHistory)} placeholder="Previous training experience, sports played, years lifting, programs followed..." style={taStyle} />
        </div>
        <div>
          <label style={labelStyle}>Injury History</label>
          <textarea value={injuryHistory} onChange={handleChange(setInjuryHistory)} placeholder="Past injuries, surgeries, current pain or restrictions, doctor clearances..." style={taStyle} />
        </div>
        <div>
          <label style={labelStyle}>Notes</label>
          <textarea value={notes} onChange={handleChange(setNotes)} placeholder="Anything else worth remembering. Mobility flags, movement quality, family notes, coaching cues that worked..." style={{ ...taStyle, minHeight: 160 }} />
        </div>
      </div>
      <div style={{ marginTop: 20, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <button onClick={handleSave} disabled={saving || !dirty} style={{ padding: '12px 32px', background: (saving || !dirty) ? '#555' : 'linear-gradient(135deg, #00ff88 0%, #00cc6a 100%)', border: 'none', borderRadius: 8, color: (saving || !dirty) ? '#aaa' : '#0a1628', fontSize: 15, fontWeight: 700, cursor: (saving || !dirty) ? 'not-allowed' : 'pointer' }}>{saving ? 'Saving...' : (dirty ? 'Save Assessment' : 'Saved')}</button>
        {dirty && <span style={{ fontSize: 12, color: '#FFA500' }}>Unsaved changes</span>}
      </div>
    </div>
  );
}

/* ===================== ASSESSMENTS PAGE (top level) ===================== */
function AssessmentsPage({ athletes, getAssessment, saveAssessment, addAthlete, logResults, getTestById, showNotification }) {
  const [selected, setSelected] = useState(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterType, setFilterType] = useState('all');
  const [creating, setCreating] = useState(false);

  // Only athletes who actually have an assessment on file (at least one filled field).
  const hasAssessment = (a) => {
    const s = getAssessment(a.id);
    if (!s) return false;
    if (s.assessment_type === 'adult') return adultHasContent(s.adult_data);
    return [s.school, s.how_heard, s.sports, s.goals, s.training_history, s.injury_history, s.notes].some(v => v && v.trim().length > 0);
  };
  const filteredAthletes = athletes.filter(a => {
    const nm = !searchTerm || (a.first_name + ' ' + a.last_name).toLowerCase().includes(searchTerm.toLowerCase());
    const tm = filterType === 'all' || (a.type || 'athlete') === filterType;
    return nm && tm && hasAssessment(a);
  }).sort((x, y) => (x.first_name + x.last_name).localeCompare(y.first_name + y.last_name));

  const iStyle = { padding: '12px 16px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 8, color: '#fff', fontSize: 16 };
  const selectedAthlete = selected ? athletes.find(a => a.id === selected) : null;

  if (creating === 'adult') {
    return <NewAdultAssessment addAthlete={addAthlete} saveAssessment={saveAssessment} logResults={logResults} getTestById={getTestById} showNotification={showNotification} onDone={(newId) => { setCreating(false); if (newId) setSelected(newId); }} onCancel={() => setCreating(false)} />;
  }
  if (creating) {
    return <NewAthleteAssessment addAthlete={addAthlete} saveAssessment={saveAssessment} logResults={logResults} getTestById={getTestById} showNotification={showNotification} onDone={(newId) => { setCreating(false); if (newId) setSelected(newId); }} onCancel={() => setCreating(false)} />;
  }

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', marginBottom: 24, flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 style={{ fontFamily: "'Archivo Black', sans-serif", fontSize: 32, marginBottom: 8 }}>Assessments</h1>
          <p style={{ color: '#888' }}>Athletes with an assessment on file. Create a new athlete and log their baseline testing in one go.</p>
        </div>
        {!selected && (
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button onClick={() => setCreating('athlete')} style={{ padding: '12px 22px', background: 'linear-gradient(135deg, #00ff88 0%, #00cc6a 100%)', border: 'none', borderRadius: 8, color: '#0a1628', fontSize: 15, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}>+ New Athlete Assessment</button>
            <button onClick={() => setCreating('adult')} style={{ padding: '12px 22px', background: 'linear-gradient(135deg, #FFA500 0%, #cc8400 100%)', border: 'none', borderRadius: 8, color: '#0a1628', fontSize: 15, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}>+ New Adult Assessment</button>
          </div>
        )}
      </div>
      {!selected && (<>
        <div style={{ display: 'flex', gap: 12, marginBottom: 24, flexWrap: 'wrap', alignItems: 'center' }}>
          <input type="text" placeholder="Search by name..." value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} style={{ ...iStyle, width: 260 }} />
          <div style={{ display: 'flex', gap: 8 }}>{['all', 'athlete', 'adult'].map(t => (<button key={t} onClick={() => setFilterType(t)} style={{ padding: '10px 16px', background: filterType === t ? 'rgba(0,212,255,0.2)' : 'rgba(255,255,255,0.05)', border: filterType === t ? '1px solid #00d4ff' : '1px solid rgba(255,255,255,0.15)', borderRadius: 6, color: filterType === t ? '#00d4ff' : '#aaa', cursor: 'pointer', fontSize: 13, fontWeight: filterType === t ? 600 : 400 }}>{t === 'all' ? 'All' : t === 'athlete' ? 'Youth' : 'Adults'}</button>))}</div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 16 }}>
          {filteredAthletes.map(a => {
            const asmt = getAssessment(a.id);
            const isAd = a.type === 'adult';
            const isAdultAsmt = asmt && asmt.assessment_type === 'adult';
            const filledFields = (asmt && !isAdultAsmt) ? [asmt.school, asmt.how_heard, asmt.sports, asmt.goals, asmt.training_history, asmt.injury_history, asmt.notes].filter(v => v && v.trim().length > 0).length : 0;
            const adultSubtitle = isAdultAsmt ? (() => { const st = asmt.adult_data && asmt.adult_data.outcome && asmt.adult_data.outcome.status; return st === 'signed_up' ? 'Signed up' : st === 'follow_up' ? 'Follow-up scheduled' : 'Adult intake on file'; })() : null;
            return (
              <div key={a.id} onClick={() => setSelected(a.id)} style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: 20, border: `1px solid ${isAd ? 'rgba(255,165,0,0.15)' : 'rgba(255,255,255,0.1)'}`, cursor: 'pointer' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start' }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                      <h3 style={{ margin: 0, fontSize: 18 }}>{a.first_name} {a.last_name}</h3>
                      {isAd && <span style={{ fontSize: 11, background: 'rgba(255,165,0,0.2)', color: '#FFA500', padding: '2px 8px', borderRadius: 10, fontWeight: 600 }}>ADULT</span>}
                    </div>
                    <p style={{ margin: 0, color: '#888', fontSize: 13 }}>{isAdultAsmt ? adultSubtitle : (filledFields > 0 ? `${filledFields} of 7 fields filled` : 'No assessment yet')}</p>
                  </div>
                  <span style={{ padding: '4px 10px', background: (isAdultAsmt || filledFields > 0) ? 'rgba(0,255,136,0.2)' : 'rgba(255,255,255,0.06)', color: (isAdultAsmt || filledFields > 0) ? '#00ff88' : '#888', borderRadius: 4, fontSize: 12, fontWeight: 600 }}>{(isAdultAsmt || filledFields > 0) ? 'On file' : 'Empty'}</span>
                </div>
              </div>
            );
          })}
        </div>
        {filteredAthletes.length === 0 && (<div style={{ textAlign: 'center', padding: 48, color: '#666' }}>{searchTerm ? 'No athletes with an assessment match that name.' : 'No assessments on file yet. Click “+ New Athlete Assessment” to add one.'}</div>)}
      </>)}
      {selectedAthlete && (
        <div>
          <button onClick={() => setSelected(null)} style={{ padding: '8px 16px', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.15)', borderRadius: 6, color: '#aaa', cursor: 'pointer', fontSize: 13, marginBottom: 20 }}>← Back to list</button>
          <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: 20, marginBottom: 20, border: `1px solid ${selectedAthlete.type === 'adult' ? 'rgba(255,165,0,0.15)' : 'rgba(255,255,255,0.1)'}` }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <h2 style={{ margin: 0, fontSize: 24, fontFamily: "'Archivo Black', sans-serif" }}>{selectedAthlete.first_name} {selectedAthlete.last_name}</h2>
              {selectedAthlete.type === 'adult' && <span style={{ fontSize: 12, background: 'rgba(255,165,0,0.2)', color: '#FFA500', padding: '3px 10px', borderRadius: 10, fontWeight: 600 }}>ADULT</span>}
            </div>
          </div>
          {(() => { const a = getAssessment(selected); return a && a.assessment_type === 'adult'
            ? <AdultAssessmentEditor athleteId={selected} getAssessment={getAssessment} saveAssessment={saveAssessment} />
            : <AssessmentEditor athleteId={selected} getAssessment={getAssessment} saveAssessment={saveAssessment} />; })()}
        </div>
      )}
    </div>
  );
}

/* ===================== NEW ATHLETE ASSESSMENT (create athlete + baseline tests) ===================== */
// The 8 baseline tests captured during a new-athlete assessment. Values are the RAW
// numbers a coach would type in Test Entry; conversion + PR logic runs through logResults.
const ASSESSMENT_TESTS = [
  { id: '5_0_5', label: '5-0-5', hint: 'sec' },
  { id: '5_10_fly', label: '5-10 Fly', hint: 'sec' },
  { id: 'max_velocity', label: 'Max Velocity', hint: '20-10 fly, sec' },
  { id: 'vertical_jump', label: 'Vertical Jump', hint: 'inches' },
  { id: 'static_jump', label: 'Static Jump', hint: 'inches' },
  { id: 'rsi', label: 'RSI', hint: 'ratio' },
  { id: 'sl_rsi_l', label: 'SL RSI Left', hint: 'ratio' },
  { id: 'sl_rsi_r', label: 'SL RSI Right', hint: 'ratio' },
];
function NewAthleteAssessment({ addAthlete, saveAssessment, logResults, getTestById, showNotification, onDone, onCancel }) {
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [birthday, setBirthday] = useState('');
  const [gender, setGender] = useState('');
  const [school, setSchool] = useState('');
  const [howHeard, setHowHeard] = useState('');
  const [sports, setSports] = useState('');
  const [goals, setGoals] = useState('');
  const [trainingHistory, setTrainingHistory] = useState('');
  const [injuryHistory, setInjuryHistory] = useState('');
  const [notes, setNotes] = useState('');
  const [testDate, setTestDate] = useState(new Date().toISOString().split('T')[0]);
  const [testVals, setTestVals] = useState({});
  const [saving, setSaving] = useState(false);

  const setTest = (id, v) => setTestVals(prev => ({ ...prev, [id]: v }));

  const iStyle = { padding: '11px 14px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 8, color: '#fff', fontSize: 15, width: '100%', boxSizing: 'border-box', fontFamily: "'Archivo', sans-serif" };
  const taStyle = { ...iStyle, minHeight: 80, lineHeight: 1.5, resize: 'vertical' };
  const labelStyle = { display: 'block', marginBottom: 8, fontSize: 12, color: '#00d4ff', textTransform: 'uppercase', letterSpacing: 1, fontWeight: 600 };
  const cardStyle = { background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: 24, border: '1px solid rgba(255,255,255,0.1)', marginBottom: 20 };

  const handleSubmit = async () => {
    if (!firstName.trim() || !lastName.trim()) { showNotification('First and last name are required', 'error'); return; }
    setSaving(true);
    const newAthlete = await addAthlete({ firstName: firstName.trim(), lastName: lastName.trim(), birthday: birthday || null, gender, type: 'athlete' });
    if (!newAthlete) { setSaving(false); showNotification('Could not create athlete', 'error'); return; }
    await saveAssessment(newAthlete.id, { school, how_heard: howHeard, sports, goals, training_history: trainingHistory, injury_history: injuryHistory, notes });
    // Build baseline test results from whatever numbers were entered.
    const toLog = [];
    ASSESSMENT_TESTS.forEach(({ id }) => {
      const val = testVals[id];
      if (val === '' || val === undefined || val === null || isNaN(parseFloat(val))) return;
      const td = getTestById(id);
      if (!td) return;
      const raw = parseFloat(val);
      const cv = td.convert_formula ? applyConversion(td, raw) : raw;
      toLog.push({ athleteId: newAthlete.id, testId: id, testDate, rawValue: raw, convertedValue: cv, unit: td.unit });
    });
    if (toLog.length > 0) await logResults(toLog);
    setSaving(false);
    showNotification(`${firstName.trim()} ${lastName.trim()} created${toLog.length ? ` with ${toLog.length} baseline test${toLog.length !== 1 ? 's' : ''}` : ''}!`);
    onDone(newAthlete.id);
  };

  return (
    <div>
      <button onClick={onCancel} style={{ padding: '8px 16px', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.15)', borderRadius: 6, color: '#aaa', cursor: 'pointer', fontSize: 13, marginBottom: 20 }}>← Back to list</button>
      <h1 style={{ fontFamily: "'Archivo Black', sans-serif", fontSize: 28, marginBottom: 20 }}>New Athlete Assessment</h1>

      <div style={cardStyle}>
        <h3 style={{ margin: '0 0 18px', fontSize: 14, color: '#00d4ff', textTransform: 'uppercase', letterSpacing: 2 }}>Athlete</h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 16 }}>
          <div><label style={labelStyle}>First Name *</label><input value={firstName} onChange={(e) => setFirstName(e.target.value)} style={iStyle} /></div>
          <div><label style={labelStyle}>Last Name *</label><input value={lastName} onChange={(e) => setLastName(e.target.value)} style={iStyle} /></div>
          <div><label style={labelStyle}>Date of Birth</label><input type="date" value={birthday} onChange={(e) => setBirthday(e.target.value)} style={iStyle} /></div>
          <div><label style={labelStyle}>Gender</label>
            <div style={{ display: 'flex', gap: 8 }}>{['Male', 'Female'].map(g => (<button key={g} onClick={() => setGender(gender === g ? '' : g)} style={{ flex: 1, padding: '11px 0', background: gender === g ? 'rgba(0,212,255,0.2)' : 'rgba(255,255,255,0.05)', border: gender === g ? '1px solid #00d4ff' : '1px solid rgba(255,255,255,0.15)', borderRadius: 8, color: gender === g ? '#00d4ff' : '#aaa', cursor: 'pointer', fontSize: 14, fontWeight: 600 }}>{g}</button>))}</div>
          </div>
        </div>
      </div>

      <div style={cardStyle}>
        <h3 style={{ margin: '0 0 18px', fontSize: 14, color: '#00d4ff', textTransform: 'uppercase', letterSpacing: 2 }}>Questionnaire</h3>
        <div style={{ display: 'grid', gap: 16 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 16 }}>
            <div><label style={labelStyle}>School</label><input value={school} onChange={(e) => setSchool(e.target.value)} placeholder="What school do they go to?" style={iStyle} /></div>
            <div><label style={labelStyle}>How They Heard About Us</label><input value={howHeard} onChange={(e) => setHowHeard(e.target.value)} placeholder="Referral, Instagram, walk-in, friend..." style={iStyle} /></div>
          </div>
          <div><label style={labelStyle}>Sports</label><input value={sports} onChange={(e) => setSports(e.target.value)} placeholder="Sports they play (e.g. Baseball, Football)..." style={iStyle} /></div>
          <div><label style={labelStyle}>Goals</label><textarea value={goals} onChange={(e) => setGoals(e.target.value)} placeholder="Short and long term goals..." style={taStyle} /></div>
          <div><label style={labelStyle}>Training History</label><textarea value={trainingHistory} onChange={(e) => setTrainingHistory(e.target.value)} placeholder="Previous training, years lifting, programs followed..." style={taStyle} /></div>
          <div><label style={labelStyle}>Injury History</label><textarea value={injuryHistory} onChange={(e) => setInjuryHistory(e.target.value)} placeholder="Past injuries, surgeries, current restrictions..." style={taStyle} /></div>
          <div><label style={labelStyle}>Notes</label><textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Anything else worth remembering..." style={taStyle} /></div>
        </div>
      </div>

      <div style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18, flexWrap: 'wrap', gap: 12 }}>
          <h3 style={{ margin: 0, fontSize: 14, color: '#00d4ff', textTransform: 'uppercase', letterSpacing: 2 }}>Baseline Testing</h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span style={{ fontSize: 12, color: '#888' }}>Test date</span><input type="date" value={testDate} onChange={(e) => setTestDate(e.target.value)} style={{ ...iStyle, width: 'auto', padding: '8px 12px', fontSize: 13 }} /></div>
        </div>
        <p style={{ margin: '0 0 16px', color: '#888', fontSize: 13 }}>Enter whatever you have — blanks are skipped. Each number logs as a test result (and a PR, since it's their first).</p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 14 }}>
          {ASSESSMENT_TESTS.map(({ id, label, hint }) => (
            <div key={id}>
              <label style={{ ...labelStyle, textTransform: 'none', letterSpacing: 0, color: '#ccc', fontSize: 13 }}>{label} <span style={{ color: '#666', fontWeight: 400 }}>({hint})</span></label>
              <input type="number" inputMode="decimal" value={testVals[id] || ''} onChange={(e) => setTest(id, e.target.value)} placeholder="—" style={iStyle} />
            </div>
          ))}
        </div>
      </div>

      <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
        <button onClick={handleSubmit} disabled={saving} style={{ padding: '14px 36px', background: saving ? '#555' : 'linear-gradient(135deg, #00ff88 0%, #00cc6a 100%)', border: 'none', borderRadius: 8, color: saving ? '#aaa' : '#0a1628', fontSize: 16, fontWeight: 700, cursor: saving ? 'not-allowed' : 'pointer' }}>{saving ? 'Saving...' : 'Create Athlete & Save Assessment'}</button>
        <button onClick={onCancel} disabled={saving} style={{ padding: '14px 24px', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.15)', borderRadius: 8, color: '#aaa', fontSize: 14, cursor: 'pointer' }}>Cancel</button>
      </div>
    </div>
  );
}

/* ===================== ADULT ASSESSMENT ===================== */
// Adult intake is stored in the assessment row's `adult_data` jsonb blob. The
// baseline tests below log to the results table (same as the athlete flow).
const ADULT_BASELINE = [
  { title: 'Vertical Jump', why: "This measures relative power, the fitness quality most strongly tied to living long. Research shows power predicts survival better than strength, and it declines earliest with age. If we're raising your watts per kilo, we're training the thing the mortality data points at.", tests: [{ id: 'vertical_jump', label: 'Vertical Jump', hint: 'inches' }] },
  { title: 'RSI', why: "This measures your spring: how well your tendons and reflexes absorb and return force. That system fades with age separately from strength, and it's what catches you when you trip. We test it so we can train it back.", tests: [{ id: 'rsi', label: 'RSI', hint: 'ratio' }] },
  { title: 'Body Comp', why: "Muscle is your retirement account and this is the statement. We track muscle mass, body fat, and waist to height because muscle is the organ of longevity and waist to height is the fastest read on metabolic health.", tests: [{ id: 'body_weight', label: 'Weight', hint: 'lb' }, { id: 'body_fat_pct', label: 'Body Fat', hint: '%' }, { id: 'lean_muscle_mass', label: 'Muscle Mass', hint: 'lb' }] },
];
const adultHasContent = (d) => {
  if (!d) return false;
  if ([d.how_heard, d.why_now, d.training_history, d.injury_history, d.injury_impact, d.prescription].some(v => v && String(v).trim())) return true;
  if (d.movement && Object.values(d.movement).some(v => v && String(v).trim())) return true;
  if (d.outcome && d.outcome.status) return true;
  return false;
};
const assembleAdultData = (data) => ({
  how_heard: data.how_heard || '', why_now: data.why_now || '', training_history: data.training_history || '',
  injury_history: data.injury_history || '', injury_impact: data.injury_impact || '',
  movement: { squat: data.squat || '', kb_deadlift: data.kb_deadlift || '', aslr: data.aslr || '', ankle_kw_left: data.ankle_kw_left || '', ankle_kw_right: data.ankle_kw_right || '' },
  prescription: data.prescription || '', outcome: { status: data.outcome_status || '', followup_date: data.followup_date || '' },
});
const flattenAdultData = (ad) => ({
  how_heard: (ad && ad.how_heard) || '', why_now: (ad && ad.why_now) || '', training_history: (ad && ad.training_history) || '',
  injury_history: (ad && ad.injury_history) || '', injury_impact: (ad && ad.injury_impact) || '',
  squat: (ad && ad.movement && ad.movement.squat) || '', kb_deadlift: (ad && ad.movement && ad.movement.kb_deadlift) || '', aslr: (ad && ad.movement && ad.movement.aslr) || '',
  ankle_kw_left: (ad && ad.movement && ad.movement.ankle_kw_left) || '', ankle_kw_right: (ad && ad.movement && ad.movement.ankle_kw_right) || '',
  prescription: (ad && ad.prescription) || '', outcome_status: (ad && ad.outcome && ad.outcome.status) || '', followup_date: (ad && ad.outcome && ad.outcome.followup_date) || '',
});

// Sections 1–5 (how heard, why now, training, injury + impact, movement screen).
function AdultFieldsTop({ data, setField, iStyle, taStyle, labelStyle, cardStyle }) {
  return (<>
    <div style={cardStyle}>
      <h3 style={{ margin: '0 0 18px', fontSize: 14, color: '#FFA500', textTransform: 'uppercase', letterSpacing: 2 }}>Intake</h3>
      <div style={{ display: 'grid', gap: 16 }}>
        <div><label style={labelStyle}>How Did You Hear About Us</label><input value={data.how_heard} onChange={(e) => setField('how_heard', e.target.value)} placeholder="Referral, Instagram, walk-in, friend..." style={iStyle} /></div>
        <div><label style={labelStyle}>Why Now</label><textarea value={data.why_now} onChange={(e) => setField('why_now', e.target.value)} placeholder="Why they reached out and what their goals are..." style={taStyle} /></div>
        <div><label style={labelStyle}>Training History</label><textarea value={data.training_history} onChange={(e) => setField('training_history', e.target.value)} placeholder="Past training, sports, lifting experience..." style={taStyle} /></div>
        <div><label style={labelStyle}>Injury History</label><textarea value={data.injury_history} onChange={(e) => setField('injury_history', e.target.value)} placeholder="Past injuries, surgeries, current pain or restrictions..." style={taStyle} /></div>
        <div><label style={labelStyle}>How It Shows Up</label><textarea value={data.injury_impact} onChange={(e) => setField('injury_impact', e.target.value)} placeholder="Where it affects their daily life, sleep, work..." style={taStyle} /></div>
      </div>
    </div>
    <div style={cardStyle}>
      <h3 style={{ margin: '0 0 18px', fontSize: 14, color: '#FFA500', textTransform: 'uppercase', letterSpacing: 2 }}>Movement Screen</h3>
      <div style={{ display: 'grid', gap: 16 }}>
        <div><label style={labelStyle}>Squat</label><textarea value={data.squat} onChange={(e) => setField('squat', e.target.value)} placeholder="Notes..." style={taStyle} /></div>
        <div><label style={labelStyle}>Kettlebell Deadlift</label><textarea value={data.kb_deadlift} onChange={(e) => setField('kb_deadlift', e.target.value)} placeholder="Notes..." style={taStyle} /></div>
        <div><label style={labelStyle}>Active Straight Leg Raise</label><textarea value={data.aslr} onChange={(e) => setField('aslr', e.target.value)} placeholder="Notes..." style={taStyle} /></div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 16 }}>
          <div><label style={labelStyle}>Ankle Knee-to-Wall — Left <span style={{ color: '#666', fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>(in, optional)</span></label><input type="number" inputMode="decimal" value={data.ankle_kw_left} onChange={(e) => setField('ankle_kw_left', e.target.value)} placeholder="—" style={iStyle} /></div>
          <div><label style={labelStyle}>Ankle Knee-to-Wall — Right <span style={{ color: '#666', fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>(in, optional)</span></label><input type="number" inputMode="decimal" value={data.ankle_kw_right} onChange={(e) => setField('ankle_kw_right', e.target.value)} placeholder="—" style={iStyle} /></div>
        </div>
      </div>
    </div>
  </>);
}
// Sections 7–8 (prescription, outcome).
function AdultFieldsBottom({ data, setField, iStyle, taStyle, labelStyle, cardStyle }) {
  const outBtn = (val, label) => (
    <button onClick={() => setField('outcome_status', data.outcome_status === val ? '' : val)} style={{ flex: 1, padding: '11px 0', background: data.outcome_status === val ? 'rgba(0,255,136,0.2)' : 'rgba(255,255,255,0.05)', border: data.outcome_status === val ? '1px solid #00ff88' : '1px solid rgba(255,255,255,0.15)', borderRadius: 8, color: data.outcome_status === val ? '#00ff88' : '#aaa', cursor: 'pointer', fontSize: 14, fontWeight: 600 }}>{label}</button>
  );
  return (<>
    <div style={cardStyle}>
      <h3 style={{ margin: '0 0 18px', fontSize: 14, color: '#FFA500', textTransform: 'uppercase', letterSpacing: 2 }}>Prescription</h3>
      <textarea value={data.prescription} onChange={(e) => setField('prescription', e.target.value)} placeholder="Coach's recommendation..." style={{ ...taStyle, minHeight: 120 }} />
    </div>
    <div style={cardStyle}>
      <h3 style={{ margin: '0 0 18px', fontSize: 14, color: '#FFA500', textTransform: 'uppercase', letterSpacing: 2 }}>Outcome</h3>
      <div style={{ display: 'flex', gap: 8, maxWidth: 360 }}>{outBtn('signed_up', 'Signed Up')}{outBtn('follow_up', 'Follow-Up')}</div>
      {data.outcome_status === 'follow_up' && (
        <div style={{ marginTop: 16, maxWidth: 240 }}><label style={labelStyle}>Follow-Up Date</label><input type="date" value={data.followup_date} onChange={(e) => setField('followup_date', e.target.value)} style={iStyle} /></div>
      )}
    </div>
  </>);
}

function NewAdultAssessment({ addAthlete, saveAssessment, logResults, getTestById, showNotification, onDone, onCancel }) {
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [birthday, setBirthday] = useState('');
  const [gender, setGender] = useState('');
  const [data, setData] = useState({});
  const [testDate, setTestDate] = useState(new Date().toISOString().split('T')[0]);
  const [testVals, setTestVals] = useState({});
  const [saving, setSaving] = useState(false);
  const setField = (k, v) => setData(prev => ({ ...prev, [k]: v }));
  const setTest = (id, v) => setTestVals(prev => ({ ...prev, [id]: v }));

  const iStyle = { padding: '11px 14px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 8, color: '#fff', fontSize: 15, width: '100%', boxSizing: 'border-box', fontFamily: "'Archivo', sans-serif" };
  const taStyle = { ...iStyle, minHeight: 80, lineHeight: 1.5, resize: 'vertical' };
  const labelStyle = { display: 'block', marginBottom: 8, fontSize: 12, color: '#FFA500', textTransform: 'uppercase', letterSpacing: 1, fontWeight: 600 };
  const cardStyle = { background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: 24, border: '1px solid rgba(255,165,0,0.15)', marginBottom: 20 };
  const fieldProps = { data, setField, iStyle, taStyle, labelStyle, cardStyle };

  const handleSubmit = async () => {
    if (!firstName.trim() || !lastName.trim()) { showNotification('First and last name are required', 'error'); return; }
    setSaving(true);
    const newAthlete = await addAthlete({ firstName: firstName.trim(), lastName: lastName.trim(), birthday: birthday || null, gender, type: 'adult' });
    if (!newAthlete) { setSaving(false); showNotification('Could not create adult client', 'error'); return; }
    await saveAssessment(newAthlete.id, { assessment_type: 'adult', adult_data: assembleAdultData(data) });
    const toLog = [];
    ADULT_BASELINE.forEach(g => g.tests.forEach(({ id }) => {
      const val = testVals[id];
      if (val === '' || val === undefined || val === null || isNaN(parseFloat(val))) return;
      const td = getTestById(id);
      if (!td) return;
      const raw = parseFloat(val);
      const cv = td.convert_formula ? applyConversion(td, raw) : raw;
      toLog.push({ athleteId: newAthlete.id, testId: id, testDate, rawValue: raw, convertedValue: cv, unit: td.unit });
    }));
    if (toLog.length > 0) await logResults(toLog);
    setSaving(false);
    showNotification(`${firstName.trim()} ${lastName.trim()} created${toLog.length ? ` with ${toLog.length} baseline test${toLog.length !== 1 ? 's' : ''}` : ''}!`);
    onDone(newAthlete.id);
  };

  return (
    <div>
      <button onClick={onCancel} style={{ padding: '8px 16px', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.15)', borderRadius: 6, color: '#aaa', cursor: 'pointer', fontSize: 13, marginBottom: 20 }}>← Back to list</button>
      <h1 style={{ fontFamily: "'Archivo Black', sans-serif", fontSize: 28, marginBottom: 20 }}>New Adult Assessment</h1>

      <div style={cardStyle}>
        <h3 style={{ margin: '0 0 18px', fontSize: 14, color: '#FFA500', textTransform: 'uppercase', letterSpacing: 2 }}>Adult Client</h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 16 }}>
          <div><label style={labelStyle}>First Name *</label><input value={firstName} onChange={(e) => setFirstName(e.target.value)} style={iStyle} /></div>
          <div><label style={labelStyle}>Last Name *</label><input value={lastName} onChange={(e) => setLastName(e.target.value)} style={iStyle} /></div>
          <div><label style={labelStyle}>Date of Birth</label><input type="date" value={birthday} onChange={(e) => setBirthday(e.target.value)} style={iStyle} /></div>
          <div><label style={labelStyle}>Gender</label>
            <div style={{ display: 'flex', gap: 8 }}>{['Male', 'Female'].map(g => (<button key={g} onClick={() => setGender(gender === g ? '' : g)} style={{ flex: 1, padding: '11px 0', background: gender === g ? 'rgba(255,165,0,0.2)' : 'rgba(255,255,255,0.05)', border: gender === g ? '1px solid #FFA500' : '1px solid rgba(255,255,255,0.15)', borderRadius: 8, color: gender === g ? '#FFA500' : '#aaa', cursor: 'pointer', fontSize: 14, fontWeight: 600 }}>{g}</button>))}</div>
          </div>
        </div>
      </div>

      <AdultFieldsTop {...fieldProps} />

      <div style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 12 }}>
          <h3 style={{ margin: 0, fontSize: 14, color: '#FFA500', textTransform: 'uppercase', letterSpacing: 2 }}>Baseline Tests</h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span style={{ fontSize: 12, color: '#888' }}>Test date</span><input type="date" value={testDate} onChange={(e) => setTestDate(e.target.value)} style={{ ...iStyle, width: 'auto', padding: '8px 12px', fontSize: 13 }} /></div>
        </div>
        <p style={{ margin: '0 0 16px', color: '#888', fontSize: 13 }}>All optional — blanks are skipped.</p>
        <div style={{ display: 'grid', gap: 18 }}>
          {ADULT_BASELINE.map(g => (
            <div key={g.title} style={{ background: 'rgba(0,0,0,0.18)', borderRadius: 10, padding: 16, borderLeft: '3px solid #FFA500' }}>
              <div style={{ fontSize: 14, fontWeight: 700, color: '#eee', marginBottom: 6 }}>{g.title}</div>
              <p style={{ margin: '0 0 14px', fontSize: 12.5, color: '#9fb3c8', lineHeight: 1.55 }}>{g.why}</p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 12 }}>
                {g.tests.map(({ id, label, hint }) => (
                  <div key={id}>
                    <label style={{ display: 'block', marginBottom: 6, fontSize: 13, color: '#ccc' }}>{label} <span style={{ color: '#666' }}>({hint})</span></label>
                    <input type="number" inputMode="decimal" value={testVals[id] || ''} onChange={(e) => setTest(id, e.target.value)} placeholder="—" style={iStyle} />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      <AdultFieldsBottom {...fieldProps} />

      <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
        <button onClick={handleSubmit} disabled={saving} style={{ padding: '14px 36px', background: saving ? '#555' : 'linear-gradient(135deg, #FFA500 0%, #cc8400 100%)', border: 'none', borderRadius: 8, color: saving ? '#aaa' : '#0a1628', fontSize: 16, fontWeight: 700, cursor: saving ? 'not-allowed' : 'pointer' }}>{saving ? 'Saving...' : 'Create Adult & Save Assessment'}</button>
        <button onClick={onCancel} disabled={saving} style={{ padding: '14px 24px', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.15)', borderRadius: 8, color: '#aaa', fontSize: 14, cursor: 'pointer' }}>Cancel</button>
      </div>
    </div>
  );
}

function AdultAssessmentEditor({ athleteId, getAssessment, saveAssessment }) {
  const existing = getAssessment(athleteId);
  const [data, setData] = useState({});
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  useEffect(() => { setData(flattenAdultData(existing && existing.adult_data)); setDirty(false); }, [athleteId, existing && existing.id, existing && existing.updated_at]);
  const setField = (k, v) => { setData(prev => ({ ...prev, [k]: v })); setDirty(true); };

  const iStyle = { padding: '11px 14px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 8, color: '#fff', fontSize: 15, width: '100%', boxSizing: 'border-box', fontFamily: "'Archivo', sans-serif" };
  const taStyle = { ...iStyle, minHeight: 80, lineHeight: 1.5, resize: 'vertical' };
  const labelStyle = { display: 'block', marginBottom: 8, fontSize: 12, color: '#FFA500', textTransform: 'uppercase', letterSpacing: 1, fontWeight: 600 };
  const cardStyle = { background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: 24, border: '1px solid rgba(255,165,0,0.15)', marginBottom: 20 };
  const fieldProps = { data, setField, iStyle, taStyle, labelStyle, cardStyle };

  const handleSave = async () => { setSaving(true); await saveAssessment(athleteId, { assessment_type: 'adult', adult_data: assembleAdultData(data) }); setSaving(false); setDirty(false); };
  const lastUpdated = existing && existing.updated_at ? new Date(existing.updated_at).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : null;

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, flexWrap: 'wrap', gap: 12 }}>
        <h3 style={{ margin: 0, fontSize: 20 }}>Adult Assessment</h3>
        {lastUpdated && <span style={{ fontSize: 12, color: '#888' }}>Last updated {lastUpdated}</span>}
      </div>
      <AdultFieldsTop {...fieldProps} />
      <AdultFieldsBottom {...fieldProps} />
      <div style={{ fontSize: 12, color: '#888', marginBottom: 16 }}>Baseline tests (vertical, RSI, body comp) are logged to this client's profile and history.</div>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
        <button onClick={handleSave} disabled={saving || !dirty} style={{ padding: '12px 32px', background: (saving || !dirty) ? '#555' : 'linear-gradient(135deg, #FFA500 0%, #cc8400 100%)', border: 'none', borderRadius: 8, color: (saving || !dirty) ? '#aaa' : '#0a1628', fontSize: 15, fontWeight: 700, cursor: (saving || !dirty) ? 'not-allowed' : 'pointer' }}>{saving ? 'Saving...' : (dirty ? 'Save Assessment' : 'Saved')}</button>
        {dirty && <span style={{ fontSize: 12, color: '#FFA500' }}>Unsaved changes</span>}
      </div>
    </div>
  );
}

/* ===================== COMBINE (shared multi-coach fast entry) ===================== */
// Four stations in run order. The 20-10 fly logs its raw time (test 20_10_fly)
// but shows a live max-velocity readout (20.45 / time) so coaches see the mph.
// 5-10 fly was dropped from the 9/26 combine (its data was lost to a save bug),
// so this combine scores on three tests. Re-add the 5-10 fly line to bring it back.
const COMBINE_TESTS = [
  { id: '5_0_5', label: '5-0-5', unit: 'sec' },
  { id: 'vertical_jump', label: 'Vertical Jump', unit: 'in' },
  { id: '20_10_fly', label: '20-10 Fly', unit: 'sec', mph: true },
];
function CombinePage({ athletes, results, getTestById, logCombineResult, setCombineMember, addAthlete, showNotification, refreshData }) {
  const [testId, setTestId] = useState('5_0_5');
  const [vals, setVals] = useState({});          // athleteId -> unsaved input text
  const [savingId, setSavingId] = useState(null);
  const [flash, setFlash] = useState({});        // athleteId -> 'ok' | 'pr'
  const [refreshing, setRefreshing] = useState(false);
  const [editRoster, setEditRoster] = useState(false);
  const [nf, setNf] = useState(''); const [nl, setNl] = useState(''); const [ng, setNg] = useState('');
  const [view, setView] = useState('enter');          // 'enter' | 'results'
  const [rankMode, setRankMode] = useState('place');  // 'place' | 'age'
  const today = new Date().toISOString().split('T')[0];

  const roster = athletes.filter(a => a.in_combine)
    .sort((x, y) => `${x.first_name} ${x.last_name}`.trim().toLowerCase().localeCompare(`${y.first_name} ${y.last_name}`.trim().toLowerCase()));
  const activeTest = COMBINE_TESTS.find(t => t.id === testId);
  const loggedFor = (aid) => results.find(r => r.athlete_id === aid && r.test_id === testId && r.test_date === today) || null;
  const loggedCount = roster.filter(a => loggedFor(a.id)).length;

  const vkey = (aid) => `${testId}::${aid}`; // input state scoped per station (no cross-station bleed)
  const save = async (a) => {
    const k = vkey(a.id);
    const v = vals[k];
    if (v == null || String(v).trim() === '' || isNaN(parseFloat(v))) return;
    setSavingId(a.id);
    let res = null;
    try { res = await logCombineResult(a.id, testId, v); } catch (e) { res = { error: true }; }
    setSavingId(null);
    if (res && res.row) {
      setVals(p => { const n = { ...p }; delete n[k]; return n; });
      setFlash(p => ({ ...p, [a.id]: res.isPR ? 'pr' : 'ok' }));
      setTimeout(() => setFlash(p => { const n = { ...p }; delete n[a.id]; return n; }), 2600);
    } else {
      // Save FAILED — keep the number in the box, flag the row red, tell the coach.
      setFlash(p => ({ ...p, [a.id]: 'fail' }));
      showNotification(`NOT saved: ${a.first_name}'s ${activeTest.label}. Number kept — tap ✓ to retry.`, 'error');
    }
  };
  const doRefresh = async () => { setRefreshing(true); await refreshData(); setRefreshing(false); };
  const addNew = async () => {
    if (!nf.trim() || !nl.trim()) { showNotification('First and last name required', 'error'); return; }
    const created = await addAthlete({ firstName: nf.trim(), lastName: nl.trim(), gender: ng, type: 'athlete' });
    if (created) { await setCombineMember(created.id, true); setNf(''); setNl(''); setNg(''); }
  };

  const stBtn = (active) => ({ flex: '1 1 auto', padding: '14px 10px', background: active ? 'linear-gradient(135deg, #00d4ff 0%, #0099cc 100%)' : 'rgba(255,255,255,0.05)', border: 'none', borderRadius: 10, color: active ? '#0a1628' : '#ccd', fontWeight: 800, fontSize: 15, cursor: 'pointer', letterSpacing: 0.3 });
  const inp = { width: 92, padding: '12px 10px', background: 'rgba(0,0,0,0.35)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 8, color: '#fff', fontSize: 18, fontWeight: 700, textAlign: 'center', fontVariantNumeric: 'tabular-nums' };

  // ---------- Results / rankings (computed only when the Results view is open) ----------
  const renderResults = () => {
    const GROUP_ORDER = ['13U Boys', '13U Girls', '14+ Boys', '14+ Girls'];
    const ageOf = (a) => calculateAge(a.birthday);
    const groupOf = (a) => { const ag = ageOf(a); if (ag == null) return null; return (ag <= 13 ? '13U' : '14+') + (genderOf(a) === 'F' ? ' Girls' : ' Boys'); };
    const ordinal = (n) => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
    // The combine "day" = latest date any roster kid logged one of the four tests.
    const rid = new Set(roster.map(a => a.id));
    let combineDate = null;
    for (const r of results) if (rid.has(r.athlete_id) && COMBINE_TESTS.some(t => t.id === r.test_id) && (!combineDate || r.test_date > combineDate)) combineDate = r.test_date;
    if (!combineDate) return <div style={{ textAlign: 'center', padding: 48, color: '#666' }}>No combine results yet. They show up here as coaches enter times.</div>;
    const combineRow = (aid, tid) => results.find(x => x.athlete_id === aid && x.test_id === tid && x.test_date === combineDate) || null;

    // Best value per athlete per test (peer pool for the age-percentile mode).
    const bestMap = {};
    COMBINE_TESTS.forEach(t => { const td = getTestById(t.id); const dir = td ? td.direction : 'higher'; const m = {}; for (const r of results) { if (r.test_id !== t.id) continue; const v = parseFloat(r.converted_value); if (isNaN(v)) continue; m[r.athlete_id] = (r.athlete_id in m) ? (dir === 'higher' ? Math.max(m[r.athlete_id], v) : Math.min(m[r.athlete_id], v)) : v; } bestMap[t.id] = m; });
    const pctlFor = (a, tid) => { const td = getTestById(tid); const row = combineRow(a.id, tid); if (!td || !row) return null; const val = parseFloat(row.converted_value); const g = genderOf(a); const ag = ageOf(a); const pool = []; for (const p of athletes) { if ((p.type || 'athlete') !== 'athlete' || genderOf(p) !== g) continue; if (ag != null) { const pa = ageOf(p); if (pa == null || Math.abs(pa - ag) > 1) continue; } const b = bestMap[tid][p.id]; if (b != null) pool.push(b); } return pctlRank(val, pool, td.direction); };
    const placeOf = (val, vals, dir) => { let better = 0; for (const v of vals) if (dir === 'higher' ? v > val : v < val) better++; return better + 1; };

    return (
      <div>
        <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
          {[['place', 'Placement'], ['age', 'Best for Age']].map(([m, l]) => (
            <button key={m} onClick={() => setRankMode(m)} style={{ flex: 1, padding: '11px 8px', background: rankMode === m ? 'linear-gradient(135deg, #00d4ff 0%, #0099cc 100%)' : 'rgba(255,255,255,0.05)', border: 'none', borderRadius: 8, color: rankMode === m ? '#0a1628' : '#ccd', fontWeight: 800, fontSize: 14, cursor: 'pointer' }}>{l}</button>
          ))}
        </div>
        <p style={{ margin: '0 0 18px', color: '#8ea3bc', fontSize: 12.5, lineHeight: 1.5 }}>{rankMode === 'place' ? 'Total placement across all three tests, lowest wins. Only athletes who did all three are eligible; ties broken by most first-place finishes.' : 'Average percentile vs same-age (±1 yr), same-sex athletes in your gym — an age-fair pound-for-pound score.'}</p>
        {GROUP_ORDER.map(g => {
          const members = roster.filter(a => groupOf(a) === g);
          if (members.length === 0) return null;
          let rows = members.map(a => {
            const cells = COMBINE_TESTS.map(t => { const row = combineRow(a.id, t.id); const td = getTestById(t.id); return { t, td, val: row ? parseFloat(row.converted_value) : null, pr: row ? !!row.is_pr : false, dir: td ? td.direction : 'higher' }; });
            return { a, cells, complete: cells.every(c => c.val != null) };
          });
          COMBINE_TESTS.forEach(t => { const vals = rows.map(r => r.cells.find(c => c.t.id === t.id).val).filter(v => v != null); rows.forEach(r => { const c = r.cells.find(x => x.t.id === t.id); c.place = c.val != null ? placeOf(c.val, vals, c.dir) : null; c.pct = rankMode === 'age' ? pctlFor(r.a, t.id) : null; }); });
          rows.forEach(r => { r.total = r.complete ? r.cells.reduce((s, c) => s + c.place, 0) : null; r.firsts = r.cells.filter(c => c.place === 1).length; const ps = r.cells.map(c => c.pct).filter(v => v != null); r.avgPct = ps.length ? Math.round(ps.reduce((s, v) => s + v, 0) / ps.length) : null; });
          const eligible = rows.filter(r => r.complete);
          const incomplete = rows.filter(r => !r.complete).sort((x, y) => x.a.first_name.localeCompare(y.a.first_name));
          if (rankMode === 'place') eligible.sort((x, y) => x.total - y.total || y.firsts - x.firsts);
          else eligible.sort((x, y) => (y.avgPct ?? -1) - (x.avgPct ?? -1));
          const ranked = [...eligible, ...incomplete];
          return (
            <div key={g} style={{ marginBottom: 26 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 10 }}>
                <h2 style={{ fontFamily: "'Archivo Black', sans-serif", fontSize: 18, margin: 0 }}>{g}</h2>
                <span style={{ color: '#5c6c82', fontSize: 12 }}>{members.length} athlete{members.length !== 1 ? 's' : ''}</span>
              </div>
              <div style={{ display: 'grid', gap: 8 }}>
                {ranked.map((r, i) => {
                  const rank = r.complete ? i + 1 : null;
                  const win = rank === 1;
                  return (
                    <div key={r.a.id} style={{ padding: '12px 14px', borderRadius: 12, background: win ? 'rgba(255,207,63,0.12)' : 'rgba(255,255,255,0.03)', border: `1px solid ${win ? 'rgba(255,207,63,0.5)' : 'rgba(255,255,255,0.1)'}` }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                        <div style={{ width: 30, textAlign: 'center', fontFamily: "'Archivo Black', sans-serif", fontSize: 18, color: win ? '#ffcf3f' : rank ? '#ccd' : '#556' }}>{win ? '🏆' : rank ? rank : '—'}</div>
                        <div style={{ flex: 1, fontWeight: 800, fontSize: 16 }}>{r.a.first_name} {r.a.last_name}</div>
                        {r.complete ? (
                          <div style={{ textAlign: 'right' }}>
                            <div style={{ fontSize: 10, color: '#8ea3bc', textTransform: 'uppercase', letterSpacing: 1 }}>{rankMode === 'place' ? 'Total' : 'Avg %ile'}</div>
                            <div style={{ fontFamily: "'Archivo Black', sans-serif", fontSize: 20, color: win ? '#ffcf3f' : '#fff' }}>{rankMode === 'place' ? r.total : (r.avgPct != null ? r.avgPct : '—')}</div>
                          </div>
                        ) : <span style={{ fontSize: 11, color: '#FFA500', fontWeight: 700 }}>incomplete</span>}
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                        {r.cells.map(c => {
                          const mph = c.t.mph && c.val ? (20.45 / c.val).toFixed(1) : null;
                          const sub = rankMode === 'place' ? (c.place ? ordinal(c.place) : '—') : (c.pct != null ? ordinal(c.pct) : '—');
                          return (
                            <div key={c.t.id} style={{ padding: '8px 10px', background: 'rgba(0,0,0,0.22)', borderRadius: 8, border: c.pr ? '1px solid rgba(255,207,63,0.45)' : '1px solid transparent' }}>
                              <div style={{ fontSize: 10, color: '#8ea3bc', textTransform: 'uppercase', letterSpacing: 0.5, display: 'flex', justifyContent: 'space-between', gap: 6 }}><span>{c.t.label}</span><span style={{ color: c.place === 1 ? '#ffcf3f' : '#5c6c82', fontWeight: 700 }}>{sub}</span></div>
                              <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginTop: 3 }}>
                                <span style={{ fontSize: 16, fontWeight: 800, color: c.val != null ? '#fff' : '#556', fontVariantNumeric: 'tabular-nums' }}>{c.val != null ? (c.td ? formatResultWithUnit(c.td, c.val) : c.val) : '—'}</span>
                                {mph && <span style={{ fontSize: 11, color: '#00d4ff', fontWeight: 700 }}>{mph}</span>}
                                {c.pr && <span style={{ fontSize: 10, color: '#ffcf3f', fontWeight: 800 }}>PR</span>}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div style={{ maxWidth: 640, margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
        <div>
          <h1 style={{ fontFamily: "'Archivo Black', sans-serif", fontSize: 30, margin: 0 }}>🏁 Combine</h1>
          <p style={{ margin: '4px 0 0', color: '#8ea3bc', fontSize: 13 }}>{roster.length} athletes · everyone enters from their own phone</p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={doRefresh} disabled={refreshing} style={{ padding: '10px 16px', background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.18)', borderRadius: 8, color: '#00d4ff', fontWeight: 700, cursor: 'pointer', fontSize: 13 }}>{refreshing ? 'Refreshing…' : '↻ Refresh'}</button>
          {view === 'enter' && <button onClick={() => setEditRoster(e => !e)} style={{ padding: '10px 16px', background: editRoster ? 'rgba(255,165,0,0.18)' : 'rgba(255,255,255,0.06)', border: `1px solid ${editRoster ? '#FFA500' : 'rgba(255,255,255,0.18)'}`, borderRadius: 8, color: editRoster ? '#FFA500' : '#aaa', fontWeight: 700, cursor: 'pointer', fontSize: 13 }}>{editRoster ? 'Done' : 'Edit roster'}</button>}
        </div>
      </div>

      <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
        {[['enter', 'Enter'], ['results', '🏆 Results']].map(([v, l]) => (
          <button key={v} onClick={() => setView(v)} style={{ flex: 1, padding: '12px', background: view === v ? 'rgba(0,255,136,0.15)' : 'rgba(255,255,255,0.05)', border: `1px solid ${view === v ? '#00ff88' : 'rgba(255,255,255,0.12)'}`, borderRadius: 10, color: view === v ? '#00ff88' : '#aaa', fontWeight: 800, fontSize: 15, cursor: 'pointer' }}>{l}</button>
        ))}
      </div>

      {view === 'enter' && (<>
      <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
        {COMBINE_TESTS.map(t => (<button key={t.id} onClick={() => setTestId(t.id)} style={stBtn(t.id === testId)}>{t.label}</button>))}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, padding: '0 4px' }}>
        <span style={{ color: '#8ea3bc', fontSize: 13 }}>Station: <b style={{ color: '#fff' }}>{activeTest.label}</b> <span style={{ color: '#5c6c82' }}>({activeTest.unit}{activeTest.mph ? ' · shows mph' : ''})</span></span>
        <span style={{ color: loggedCount === roster.length && roster.length > 0 ? '#00ff88' : '#8ea3bc', fontSize: 13, fontWeight: 700 }}>{loggedCount} / {roster.length} logged</span>
      </div>

      <div style={{ display: 'grid', gap: 8 }}>
        {roster.map(a => {
          const k = vkey(a.id);
          const logged = loggedFor(a.id);
          const shown = vals[k] !== undefined ? vals[k] : (logged ? String(logged.raw_value) : '');
          const fl = flash[a.id];
          const done = !!logged;
          const hasVal = vals[k] !== undefined && String(vals[k]).trim() !== '';
          const mph = activeTest.mph && shown && !isNaN(parseFloat(shown)) && parseFloat(shown) > 0 ? (20.45 / parseFloat(shown)).toFixed(1) : null;
          const bg = fl === 'fail' ? 'rgba(255,80,80,0.16)' : fl === 'pr' ? 'rgba(255,207,63,0.15)' : fl === 'ok' ? 'rgba(0,255,136,0.12)' : done ? 'rgba(0,255,136,0.05)' : 'rgba(255,255,255,0.03)';
          const bord = fl === 'fail' ? '#ff5050' : fl === 'pr' ? 'rgba(255,207,63,0.5)' : done ? 'rgba(0,255,136,0.25)' : 'rgba(255,255,255,0.1)';
          return (
            <div key={a.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', background: bg, border: `1px solid ${bord}`, borderRadius: 10 }}>
              {editRoster && <button onClick={() => setCombineMember(a.id, false)} style={{ background: 'none', border: 'none', color: '#ff6666', fontSize: 18, cursor: 'pointer', padding: '0 4px' }}>✕</button>}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 15, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{a.first_name} {a.last_name}</div>
                {fl === 'fail' ? <div style={{ fontSize: 11, color: '#ff7676', fontWeight: 800 }}>✕ did not save — tap ✓ to retry</div> : done && <div style={{ fontSize: 11, color: '#00ff88', fontWeight: 700 }}>✓ logged {logged.raw_value}{logged.is_pr ? ' · PR' : ''}</div>}
              </div>
              {mph && <div style={{ fontSize: 13, color: '#00d4ff', fontWeight: 800, minWidth: 62, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{mph} mph</div>}
              <input type="number" inputMode="decimal" value={shown} placeholder="—" onWheel={(e) => e.currentTarget.blur()}
                onChange={(e) => setVals(p => ({ ...p, [k]: e.target.value }))}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.currentTarget.blur(); save(a); } }}
                style={inp} />
              <button onClick={() => save(a)} disabled={savingId === a.id || !hasVal} style={{ padding: '11px 0', width: 48, background: hasVal ? 'linear-gradient(135deg, #00ff88 0%, #00cc6a 100%)' : 'rgba(255,255,255,0.06)', border: 'none', borderRadius: 8, color: hasVal ? '#0a1628' : '#556', fontSize: 18, fontWeight: 800, cursor: 'pointer' }}>{savingId === a.id ? '…' : '✓'}</button>
            </div>
          );
        })}
        {roster.length === 0 && <div style={{ textAlign: 'center', padding: 40, color: '#666' }}>No athletes in the combine yet. Tap “Edit roster” to add some.</div>}
      </div>

      {editRoster && (
        <div style={{ marginTop: 18, padding: 16, background: 'rgba(255,165,0,0.05)', border: '1px solid rgba(255,165,0,0.2)', borderRadius: 12 }}>
          <h3 style={{ margin: '0 0 12px', fontSize: 13, color: '#FFA500', textTransform: 'uppercase', letterSpacing: 1.5 }}>Add to roster</h3>
          <div style={{ marginBottom: 14 }}>
            <AthleteSearchPicker athletes={athletes} value={null} onChange={(id) => id && setCombineMember(id, true)} excludeIds={roster.map(a => a.id)} placeholder="Search an existing athlete to add…" filterType="athlete" />
          </div>
          <div style={{ fontSize: 12, color: '#8ea3bc', marginBottom: 8, fontWeight: 600 }}>…or create a brand-new athlete</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input value={nf} onChange={(e) => setNf(e.target.value)} placeholder="First" style={{ ...inp, width: 120, textAlign: 'left', fontSize: 15, fontWeight: 500 }} />
            <input value={nl} onChange={(e) => setNl(e.target.value)} placeholder="Last" style={{ ...inp, width: 120, textAlign: 'left', fontSize: 15, fontWeight: 500 }} />
            {['Male', 'Female'].map(g => (<button key={g} onClick={() => setNg(ng === g ? '' : g)} style={{ padding: '10px 16px', background: ng === g ? 'rgba(0,212,255,0.2)' : 'rgba(255,255,255,0.05)', border: ng === g ? '1px solid #00d4ff' : '1px solid rgba(255,255,255,0.15)', borderRadius: 8, color: ng === g ? '#00d4ff' : '#aaa', cursor: 'pointer', fontWeight: 700 }}>{g}</button>))}
            <button onClick={addNew} style={{ padding: '11px 20px', background: 'linear-gradient(135deg, #00ff88 0%, #00cc6a 100%)', border: 'none', borderRadius: 8, color: '#0a1628', fontWeight: 700, cursor: 'pointer' }}>Add</button>
          </div>
        </div>
      )}
      </>)}
      {view === 'results' && renderResults()}
    </div>
  );
}

/* ===================== RECENT PRS + RESULTS EXPLORER ===================== */
// Remembers the Recent PRs filter selections so they survive a round-trip to an
// athlete's chart and back — lets the coach click through kids without re-filtering.
const recentPRsMemory = { view: 'recent', timeFrame: 'week', filterTest: '', filterAthlete: null };
function RecentPRsPage({ athletes, results, getTestById, testDefs, onSelectAthlete, onSelectResult }) {
  const [view, setView] = useState(recentPRsMemory.view);
  const [timeFrame, setTimeFrame] = useState(recentPRsMemory.timeFrame);
  const [filterTest, setFilterTest] = useState(recentPRsMemory.filterTest);
  const [filterAthlete, setFilterAthlete] = useState(recentPRsMemory.filterAthlete);
  useEffect(() => { recentPRsMemory.view = view; recentPRsMemory.timeFrame = timeFrame; recentPRsMemory.filterTest = filterTest; recentPRsMemory.filterAthlete = filterAthlete; }, [view, timeFrame, filterTest, filterAthlete]);
  const [explorerTest, setExplorerTest] = useState('');
  const [explorerGender, setExplorerGender] = useState('all');
  const [explorerClub, setExplorerClub] = useState('');
  const [explorerClubGroup, setExplorerClubGroup] = useState('');
  const explorerClubNames = [...new Set(athletes.filter(a => a.type === 'club' && a.club).map(a => a.club))].sort();
  const explorerClubGroups = explorerClub ? [...new Set(athletes.filter(a => a.type === 'club' && a.club === explorerClub && a.club_group).map(a => a.club_group))].sort() : [];
  const [sessionDate, setSessionDate] = useState(new Date().toISOString().split('T')[0]);
  const [sessionTest, setSessionTest] = useState('');
  const [explorerAgeMin, setExplorerAgeMin] = useState(''); const [explorerAgeMax, setExplorerAgeMax] = useState('');
  const agePresets = [['all', 'All'], ['10u', '10U'], ['12u', '12U'], ['14u', '14U'], ['15p', '15+']];
  const agePresetBounds = { all: ['', ''], '10u': ['', '10'], '12u': ['', '12'], '14u': ['', '14'], '15p': ['15', ''] };
  const applyAgePreset = (v) => { const [lo, hi] = agePresetBounds[v]; setExplorerAgeMin(lo); setExplorerAgeMax(hi); };
  const agePresetActive = (v) => { const [lo, hi] = agePresetBounds[v]; return explorerAgeMin === lo && explorerAgeMax === hi; };

  const now = new Date(); const cutoff = new Date(now);
  if (timeFrame === 'week') cutoff.setDate(cutoff.getDate() - 7);
  else if (timeFrame === 'month') cutoff.setDate(cutoff.getDate() - 30);
  else cutoff.setDate(cutoff.getDate() - 90);
  const recentPRs = results.filter(r => r.is_pr && new Date(r.test_date) >= cutoff).filter(r => !filterTest || r.test_id === filterTest).filter(r => !filterAthlete || r.athlete_id === filterAthlete).sort((a, b) => new Date(b.test_date) - new Date(a.test_date));
  const iStyle = { padding: '12px 16px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 8, color: '#fff', fontSize: 16 };
  const timeLabels = { week: '1 Week', month: '1 Month', quarter: '3 Months' };

  const explorerTestDef = explorerTest ? getTestById(explorerTest) : null;
  const explorerResults = (() => {
    if (!explorerTest) return [];
    const prMap = {};
    results.filter(r => r.test_id === explorerTest).forEach(r => {
      const val = parseFloat(r.converted_value);
      if (isNaN(val)) return;
      const a = athletes.find(x => x.id === r.athlete_id);
      if (!a) return;
      if (explorerClub) {
        // Club view: only this club's athletes (optionally narrowed to one group).
        // Gender / age filters don't apply here — club kids have no birthdays on file.
        if (a.type !== 'club' || a.club !== explorerClub) return;
        if (explorerClubGroup && a.club_group !== explorerClubGroup) return;
      } else {
        // General view: keep club athletes out so the normal leaderboards stay clean.
        if ((a.type || 'athlete') === 'club') return;
        if (explorerGender !== 'all') {
          const g = (a.gender || '').toLowerCase();
          if (explorerGender === 'female' && g !== 'female') return;
          if (explorerGender === 'male' && g === 'female') return;
        }
        if (explorerAgeMin !== '' || explorerAgeMax !== '') {
          const age = calculateAge(a.birthday);
          if (age == null || isNaN(age)) return;
          if (explorerAgeMin !== '' && age < parseInt(explorerAgeMin, 10)) return;
          if (explorerAgeMax !== '' && age > parseInt(explorerAgeMax, 10)) return;
        }
      }
      const key = r.athlete_id;
      if (!prMap[key]) {
        prMap[key] = { athlete: a, value: val, date: r.test_date };
      } else {
        const isBetter = explorerTestDef?.direction === 'lower' ? val < prMap[key].value : val > prMap[key].value;
        if (isBetter) prMap[key] = { athlete: a, value: val, date: r.test_date };
      }
    });
    const list = Object.values(prMap);
    list.sort((a, b) => explorerTestDef?.direction === 'lower' ? a.value - b.value : b.value - a.value);
    return list;
  })();

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24, flexWrap: 'wrap', gap: 12 }}>
        <h1 style={{ fontFamily: "'Archivo Black', sans-serif", fontSize: 32, margin: 0 }}>{view === 'recent' ? 'Recent PRs' : view === 'explorer' ? 'Results Explorer' : 'Sessions'}</h1>
        <div style={{ display: 'flex', gap: 0, borderRadius: 8, overflow: 'hidden', border: '1px solid rgba(255,255,255,0.1)' }}>
          {[['recent', 'Recent PRs'], ['explorer', 'Results Explorer'], ['sessions', '📸 Sessions']].map(([v, l]) => (
            <button key={v} onClick={() => setView(v)} style={{ padding: '10px 20px', background: view === v ? 'rgba(0,212,255,0.2)' : 'transparent', border: 'none', borderBottom: view === v ? '2px solid #00d4ff' : '2px solid transparent', color: view === v ? '#00d4ff' : '#666', fontWeight: view === v ? 700 : 400, cursor: 'pointer', fontSize: 14 }}>{l}</button>
          ))}
        </div>
      </div>

      {view === 'recent' && (
        <div>
          <p style={{ color: '#888', marginBottom: 24 }}>See who's been setting personal records</p>
          <div style={{ display: 'flex', gap: 16, marginBottom: 24, flexWrap: 'wrap', alignItems: 'end' }}>
            <div><label style={{ display: 'block', marginBottom: 8, fontSize: 14, color: '#aaa' }}>Time Frame</label><div style={{ display: 'flex', gap: 8 }}>{['week', 'month', 'quarter'].map(tf => (<button key={tf} onClick={() => setTimeFrame(tf)} style={{ padding: '12px 24px', background: timeFrame === tf ? 'linear-gradient(135deg, #00d4ff 0%, #0099cc 100%)' : 'rgba(255,255,255,0.05)', border: 'none', borderRadius: 8, color: timeFrame === tf ? '#0a1628' : '#aaa', fontWeight: timeFrame === tf ? 700 : 400, cursor: 'pointer', fontSize: 14 }}>{timeLabels[tf]}</button>))}</div></div>
            <div style={{ flex: '1 1 200px', maxWidth: 300 }}><label style={{ display: 'block', marginBottom: 8, fontSize: 14, color: '#aaa' }}>Filter by Person</label><AthleteSearchPicker athletes={athletes} value={filterAthlete} onChange={(id) => setFilterAthlete(id)} placeholder="All people..." /></div>
            <div><label style={{ display: 'block', marginBottom: 8, fontSize: 14, color: '#aaa' }}>Filter by Test</label><select value={filterTest} onChange={(e) => setFilterTest(e.target.value)} style={{ ...iStyle, width: 220 }}><option value="">All Tests</option>{testDefs.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></div>
            <div style={{ padding: '12px 20px', background: 'rgba(0,255,136,0.15)', borderRadius: 8, color: '#00ff88', fontWeight: 700, fontSize: 18 }}>{recentPRs.length} PR{recentPRs.length !== 1 ? 's' : ''}</div>
          </div>
          {recentPRs.length > 0 ? (<div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 12, border: '1px solid rgba(255,255,255,0.1)', overflow: 'hidden' }}>{recentPRs.map((r) => { const a = athletes.find(x => x.id === r.athlete_id); const t = getTestById(r.test_id); const age = a ? calculateAge(a.birthday) : null; const dateStr = new Date(r.test_date).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }); const isAdult = a && a.type === 'adult'; return (<div key={r.id} style={{ display: 'flex', alignItems: 'center', padding: '16px 24px', borderBottom: '1px solid rgba(255,255,255,0.05)', gap: 16 }}><div style={{ fontSize: 24 }}>🏆</div><div style={{ flex: 1 }}><div style={{ fontWeight: 600, fontSize: 16, display: 'flex', alignItems: 'center', gap: 8 }}>{a && onSelectAthlete ? (<span onClick={() => onSelectAthlete(a.id)} style={{ cursor: 'pointer', color: '#00d4ff', textDecoration: 'underline', textDecorationColor: 'rgba(0,212,255,0.4)' }}>{`${a.first_name} ${a.last_name}`}</span>) : (a ? `${a.first_name} ${a.last_name}` : 'Unknown')}{isAdult && <span style={{ fontSize: 11, background: 'rgba(255,165,0,0.2)', color: '#FFA500', padding: '1px 6px', borderRadius: 8, fontWeight: 600 }}>ADULT</span>}</div><div style={{ color: '#888', fontSize: 13 }}>{age && `${age} yrs · `}{t?.name} · {dateStr}</div></div>{(a && onSelectResult) ? (<div onClick={() => onSelectResult(r.athlete_id, r.test_id)} title="View progress chart" style={{ fontSize: 22, fontWeight: 800, color: '#00ff88', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, textDecoration: 'underline', textDecorationColor: 'rgba(0,255,136,0.4)' }}>{t ? (t.convert_formula ? formatWithRaw(t, r.converted_value, r.raw_value) : formatResultWithUnit(t, r.converted_value)) : r.converted_value}<span style={{ fontSize: 14 }}>📈</span></div>) : (<div style={{ fontSize: 22, fontWeight: 800, color: '#00ff88' }}>{t ? (t.convert_formula ? formatWithRaw(t, r.converted_value, r.raw_value) : formatResultWithUnit(t, r.converted_value)) : r.converted_value}</div>)}</div>); })}</div>) : (<div style={{ textAlign: 'center', padding: 48, color: '#666' }}><p style={{ fontSize: 18 }}>No PRs in the selected time frame.</p></div>)}
        </div>
      )}

      {view === 'explorer' && (
        <div>
          <p style={{ color: '#888', fontSize: 14, marginTop: 0, marginBottom: 20 }}>Select a test to see every athlete's personal best, ranked from top to bottom. Filter by gender and age to compare within groups.</p>
          <div style={{ display: 'flex', gap: 12, marginBottom: 24, flexWrap: 'wrap', alignItems: 'end' }}>
            <div style={{ flex: '1 1 260px' }}>
              <label style={{ display: 'block', marginBottom: 6, fontSize: 12, color: '#888', textTransform: 'uppercase', letterSpacing: 1 }}>Test</label>
              <select value={explorerTest} onChange={(e) => setExplorerTest(e.target.value)} style={{ ...iStyle, width: '100%', fontSize: 14 }}>
                <option value="">Choose a test...</option>
                {testDefs.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </div>
            {explorerClubNames.length > 0 && (
              <div>
                <label style={{ display: 'block', marginBottom: 6, fontSize: 12, color: '#888', textTransform: 'uppercase', letterSpacing: 1 }}>Club</label>
                <select value={explorerClub} onChange={(e) => { setExplorerClub(e.target.value); setExplorerClubGroup(''); }} style={{ ...iStyle, fontSize: 14, borderColor: explorerClub ? '#8b5cf6' : 'rgba(255,255,255,0.2)' }}>
                  <option value="">No club (all athletes)</option>
                  {explorerClubNames.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
            )}
            {explorerClub && explorerClubGroups.length > 0 && (
              <div>
                <label style={{ display: 'block', marginBottom: 6, fontSize: 12, color: '#888', textTransform: 'uppercase', letterSpacing: 1 }}>Group</label>
                <div style={{ display: 'flex', gap: 0, borderRadius: 8, overflow: 'hidden', border: '1px solid rgba(255,255,255,0.1)' }}>
                  {[['', 'All'], ...explorerClubGroups.map(g => [g, g])].map(([v, l]) => (
                    <button key={v || 'all'} onClick={() => setExplorerClubGroup(v)} style={{ padding: '10px 16px', background: explorerClubGroup === v ? 'rgba(139,92,246,0.25)' : 'transparent', border: 'none', borderBottom: explorerClubGroup === v ? '2px solid #8b5cf6' : '2px solid transparent', color: explorerClubGroup === v ? '#c4b5fd' : '#666', fontWeight: explorerClubGroup === v ? 700 : 400, cursor: 'pointer', fontSize: 13 }}>{l}</button>
                  ))}
                </div>
              </div>
            )}
            {!explorerClub && (
              <div>
                <label style={{ display: 'block', marginBottom: 6, fontSize: 12, color: '#888', textTransform: 'uppercase', letterSpacing: 1 }}>Gender</label>
                <div style={{ display: 'flex', gap: 0, borderRadius: 8, overflow: 'hidden', border: '1px solid rgba(255,255,255,0.1)' }}>
                  {[['all', 'All'], ['male', 'Boys'], ['female', 'Girls']].map(([v, l]) => (
                    <button key={v} onClick={() => setExplorerGender(v)} style={{ padding: '10px 16px', background: explorerGender === v ? 'rgba(0,212,255,0.2)' : 'transparent', border: 'none', borderBottom: explorerGender === v ? '2px solid #00d4ff' : '2px solid transparent', color: explorerGender === v ? '#00d4ff' : '#666', fontWeight: explorerGender === v ? 700 : 400, cursor: 'pointer', fontSize: 13 }}>{l}</button>
                  ))}
                </div>
              </div>
            )}
            {!explorerClub && (
              <div>
                <label style={{ display: 'block', marginBottom: 6, fontSize: 12, color: '#888', textTransform: 'uppercase', letterSpacing: 1 }}>Age</label>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <div style={{ display: 'flex', gap: 0, borderRadius: 8, overflow: 'hidden', border: '1px solid rgba(255,255,255,0.1)' }}>
                    {agePresets.map(([v, l]) => { const active = agePresetActive(v); return (<button key={v} onClick={() => applyAgePreset(v)} style={{ padding: '10px 14px', background: active ? 'rgba(0,212,255,0.2)' : 'transparent', border: 'none', borderBottom: active ? '2px solid #00d4ff' : '2px solid transparent', color: active ? '#00d4ff' : '#666', fontWeight: active ? 700 : 400, cursor: 'pointer', fontSize: 13 }}>{l}</button>); })}
                  </div>
                  <input type="number" min="0" placeholder="Min" value={explorerAgeMin} onChange={(e) => setExplorerAgeMin(e.target.value)} onWheel={(e) => e.currentTarget.blur()} style={{ width: 60, padding: '9px 10px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 8, color: '#fff', fontSize: 14 }} />
                  <span style={{ color: '#666' }}>–</span>
                  <input type="number" min="0" placeholder="Max" value={explorerAgeMax} onChange={(e) => setExplorerAgeMax(e.target.value)} onWheel={(e) => e.currentTarget.blur()} style={{ width: 60, padding: '9px 10px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 8, color: '#fff', fontSize: 14 }} />
                </div>
              </div>
            )}
            {explorerTest && <div style={{ padding: '10px 16px', background: explorerClub ? 'rgba(139,92,246,0.15)' : 'rgba(0,212,255,0.1)', borderRadius: 8, color: explorerClub ? '#c4b5fd' : '#00d4ff', fontWeight: 700, fontSize: 14 }}>{explorerResults.length} athletes</div>}
          </div>
          {explorerTest && explorerResults.length > 0 ? (
            <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 12, border: '1px solid rgba(255,255,255,0.1)', overflow: 'hidden' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '48px 1fr 80px 120px', gap: 12, padding: '12px 24px', borderBottom: '2px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.03)' }}>
                <div style={{ fontSize: 11, color: '#00d4ff', textTransform: 'uppercase', letterSpacing: 1, fontWeight: 700 }}>Rank</div>
                <div style={{ fontSize: 11, color: '#00d4ff', textTransform: 'uppercase', letterSpacing: 1, fontWeight: 700 }}>Athlete</div>
                <div style={{ fontSize: 11, color: '#00d4ff', textTransform: 'uppercase', letterSpacing: 1, fontWeight: 700, textAlign: 'center' }}>Age</div>
                <div style={{ fontSize: 11, color: '#00d4ff', textTransform: 'uppercase', letterSpacing: 1, fontWeight: 700, textAlign: 'right' }}>Best</div>
              </div>
              {explorerResults.map((row, i) => {
                const age = calculateAge(row.athlete.birthday);
                const gold = '#C8963E';
                const rankColors = [gold, '#A0A0B0', '#A0622A'];
                const rc = i < 3 ? rankColors[i] : '#666';
                return (
                  <div key={row.athlete.id} style={{ display: 'grid', gridTemplateColumns: '48px 1fr 80px 120px', gap: 12, padding: '14px 24px', borderBottom: '1px solid rgba(255,255,255,0.05)', alignItems: 'center', ...(i < 3 ? { background: `${rc}08` } : {}) }}>
                    <div style={{ fontSize: i < 3 ? 20 : 16, color: rc, fontWeight: 700, textAlign: 'center' }}>
                      {i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : i + 1}
                    </div>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 15, ...(onSelectAthlete ? { color: '#00d4ff', cursor: 'pointer', textDecoration: 'underline', textDecorationColor: 'rgba(0,212,255,0.4)' } : {}) }} onClick={onSelectAthlete ? () => onSelectAthlete(row.athlete.id) : undefined}>{row.athlete.first_name} {row.athlete.last_name}</div>
                      <div style={{ fontSize: 11, color: '#555' }}>{row.athlete.gender}{row.athlete.type === 'adult' ? ' · Adult' : ''}{row.athlete.type === 'club' && row.athlete.club_group ? ` · ${row.athlete.club_group}` : ''}</div>
                    </div>
                    <div style={{ textAlign: 'center', fontSize: 14, color: '#aaa' }}>{age !== null ? age : ''}</div>
                    <div style={{ textAlign: 'right', fontSize: 18, fontWeight: 800, color: i === 0 ? '#00ff88' : '#00d4ff' }}>
                      {explorerTestDef ? formatResultWithUnit(explorerTestDef, row.value) : row.value}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : explorerTest ? (
            <div style={{ textAlign: 'center', padding: 48, color: '#666' }}>No results for this test yet.</div>
          ) : (
            <div style={{ textAlign: 'center', padding: 48, color: '#666' }}>Select a test above to see the leaderboard.</div>
          )}
        </div>
      )}

      {view === 'sessions' && (() => {
        const dayResults = results.filter(r => String(r.test_date).slice(0, 10) === sessionDate);
        // Tests logged that day, with unique-athlete counts.
        const testMap = {};
        dayResults.forEach(r => { if (!testMap[r.test_id]) testMap[r.test_id] = new Set(); testMap[r.test_id].add(r.athlete_id); });
        const testsOnDate = Object.keys(testMap).map(tid => ({ id: tid, def: getTestById(tid), count: testMap[tid].size }))
          .filter(t => t.def).sort((a, b) => b.count - a.count);
        // Leaderboard for the selected test: best result per athlete that day.
        const selDef = sessionTest ? getTestById(sessionTest) : null;
        let leaderboard = [];
        if (selDef) {
          const byAth = {};
          dayResults.filter(r => r.test_id === sessionTest).forEach(r => {
            const a = athletes.find(x => x.id === r.athlete_id); if (!a) return;
            const val = parseFloat(r.converted_value); if (isNaN(val)) return;
            const cur = byAth[r.athlete_id];
            const better = !cur || (selDef.direction === 'lower' ? val < cur.value : val > cur.value);
            if (better) byAth[r.athlete_id] = { athlete: a, value: val, raw: r.raw_value, isPR: !!r.is_pr };
            else if (cur && r.is_pr) cur.isPR = true;
          });
          leaderboard = Object.values(byAth).sort((a, b) => selDef.direction === 'lower' ? a.value - b.value : b.value - a.value);
        }
        const dateText = new Date(sessionDate + 'T00:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
        const shareIt = () => exportSessionLeaderboardImage({
          testName: selDef.name, dateText,
          rows: leaderboard.map(r => ({ name: `${r.athlete.first_name} ${r.athlete.last_name}`, valueText: formatResultWithUnit(selDef, r.value), isPR: r.isPR })),
        });
        return (
          <div>
            <p style={{ color: '#888', fontSize: 14, marginTop: 0, marginBottom: 20 }}>Pull up any day's testing session, ranked best-to-worst. Share the leaderboard to your story — PRs in gold with a trophy.</p>
            <div style={{ display: 'flex', gap: 12, marginBottom: 24, flexWrap: 'wrap', alignItems: 'end' }}>
              <div>
                <label style={{ display: 'block', marginBottom: 6, fontSize: 12, color: '#888', textTransform: 'uppercase', letterSpacing: 1 }}>Date</label>
                <input type="date" value={sessionDate} onChange={(e) => { setSessionDate(e.target.value); setSessionTest(''); }} style={{ ...iStyle, fontSize: 14, colorScheme: 'dark' }} />
              </div>
              <div style={{ flex: '1 1 260px' }}>
                <label style={{ display: 'block', marginBottom: 6, fontSize: 12, color: '#888', textTransform: 'uppercase', letterSpacing: 1 }}>Test {testsOnDate.length > 0 ? `(${testsOnDate.length} logged this day)` : ''}</label>
                <select value={sessionTest} onChange={(e) => setSessionTest(e.target.value)} style={{ ...iStyle, width: '100%', fontSize: 14 }}>
                  <option value="">{testsOnDate.length ? 'Choose a test...' : 'No sessions logged this day'}</option>
                  {testsOnDate.map(t => <option key={t.id} value={t.id}>{t.def.name} — {t.count} athlete{t.count !== 1 ? 's' : ''}</option>)}
                </select>
              </div>
              {selDef && leaderboard.length > 0 && (
                <button onClick={shareIt} style={{ padding: '12px 20px', background: 'linear-gradient(135deg, #ffd700 0%, #e0a800 100%)', border: 'none', borderRadius: 8, color: '#0a1628', fontWeight: 800, fontSize: 14, cursor: 'pointer', letterSpacing: 0.5 }}>📸 Share Leaderboard</button>
              )}
            </div>
            {selDef && leaderboard.length > 0 ? (
              <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: 20, border: '1px solid rgba(255,255,255,0.1)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 12 }}>
                  <h2 style={{ margin: 0, fontSize: 20, fontFamily: "'Archivo Black', sans-serif" }}>{selDef.name}</h2>
                  <span style={{ fontSize: 13, color: '#888' }}>{dateText} · {leaderboard.length} athlete{leaderboard.length !== 1 ? 's' : ''}</span>
                </div>
                {leaderboard.map((r, i) => (
                  <div key={r.athlete.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '9px 12px', margin: '3px 0', borderRadius: 8, background: r.isPR ? 'rgba(255,215,0,0.1)' : (i % 2 === 0 ? 'rgba(255,255,255,0.02)' : 'transparent'), borderLeft: r.isPR ? '3px solid #ffd700' : '3px solid transparent' }}>
                    <span style={{ width: 26, textAlign: 'center', fontWeight: 800, fontSize: 15, color: r.isPR ? '#ffd700' : '#6b7a8d', fontFamily: "'Archivo Black', sans-serif" }}>{i + 1}</span>
                    <span style={{ flex: 1, fontWeight: 700, fontSize: 16, color: r.isPR ? '#ffd700' : '#e8e8e8' }}>{r.athlete.first_name} {r.athlete.last_name}</span>
                    <span style={{ fontWeight: 800, fontSize: 17, color: r.isPR ? '#ffd700' : '#00d4ff' }}>{r.isPR ? '🏆 ' : ''}{formatResultWithUnit(selDef, r.value)}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div style={{ textAlign: 'center', padding: 48, color: '#666' }}>{testsOnDate.length ? 'Pick a test above to see the session leaderboard.' : 'No results were logged on this date. Pick another day.'}</div>
            )}
          </div>
        );
      })()}
    </div>
  );
}

/* ===================== JUMP CALCULATOR ===================== */
function JumpCalcPage({ athletes, setAthletes, results, logResults, getPR, showNotification }) {
  const [testDate, setTestDate] = useState(new Date().toISOString().split('T')[0]);
  const [rows, setRows] = useState([]); const [saving, setSaving] = useState(false);
  const [lastSaved, setLastSaved] = useState([]);
  const addRow = (athleteId) => { setLastSaved([]); const athlete = athletes.find(a => a.id === athleteId); if (!athlete || rows.find(r => r.athleteId === athleteId)) return; const reach = athlete.standing_reach || null; setRows([...rows, { athleteId, reachFeet: reach ? String(Math.floor(reach / 12)) : '', reachInches: reach ? String(parseFloat((reach % 12).toFixed(1))) : '', touchFeet: '', touchInches: '', saved: false }]); };
  const updateRow = (index, field, value) => { const nr = [...rows]; nr[index][field] = value; nr[index].saved = false; setRows(nr); };
  const removeRow = (index) => setRows(rows.filter((_, i) => i !== index));
  const getReachTotal = (row) => (row.reachFeet !== '' && row.reachInches !== '') ? parseInt(row.reachFeet) * 12 + parseFloat(row.reachInches) : null;
  const getTouchTotal = (row) => (row.touchFeet !== '' && row.touchInches !== '') ? parseInt(row.touchFeet) * 12 + parseFloat(row.touchInches) : null;
  const getJumpResult = (row) => { const r = getReachTotal(row); const t = getTouchTotal(row); return (r !== null && t !== null && t > r) ? parseFloat((t - r).toFixed(1)) : null; };
  const usedIds = rows.map(r => r.athleteId);
  const saveAll = async () => {
    setSaving(true);
    const toSave = rows.filter(r => getJumpResult(r) !== null && !r.saved);
    for (const row of toSave) { const athlete = athletes.find(a => a.id === row.athleteId); const reachTotal = getReachTotal(row); if (reachTotal !== null && reachTotal !== athlete?.standing_reach) { await supabase.from('athletes').update({ standing_reach: reachTotal }).eq('id', row.athleteId); setAthletes(prev => prev.map(a => a.id === row.athleteId ? { ...a, standing_reach: reachTotal } : a)); } }
    // Old PR is read before saving, so the summary can show it under the new one.
    const summary = toSave.map(row => { const athlete = athletes.find(a => a.id === row.athleteId); const value = getJumpResult(row); const oldPR = getPR(row.athleteId, 'approach_jump'); return { athleteId: row.athleteId, name: `${athlete?.first_name || ''} ${athlete?.last_name || ''}`.trim(), value, oldPR, isPR: oldPR === null || value > oldPR }; });
    const resultsToLog = toSave.map(row => ({ athleteId: row.athleteId, testId: 'approach_jump', testDate, rawValue: getJumpResult(row), convertedValue: getJumpResult(row), unit: 'inches' }));
    if (resultsToLog.length > 0) await logResults(resultsToLog);
    // Clear the group that just saved so the next group starts fresh; keep anyone still missing a touch height.
    const savedIds = toSave.map(r => r.athleteId);
    setRows(rows.filter(r => !savedIds.includes(r.athleteId)));
    setLastSaved(summary); setSaving(false);
  };
  const savedCount = rows.filter(r => r.saved).length; const readyCount = rows.filter(r => getJumpResult(r) !== null && !r.saved).length;
  const iStyle = { padding: '10px 12px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 8, color: '#fff', fontSize: 16, textAlign: 'center' };
  return (
    <div>
      <h1 style={{ fontFamily: "'Archivo Black', sans-serif", fontSize: 32, marginBottom: 8 }}>Jump Calculator</h1>
      <p style={{ color: '#888', marginBottom: 24 }}>Calculate approach jumps for the whole class</p>
      <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: 24, marginBottom: 24, border: '1px solid rgba(255,255,255,0.1)' }}><div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, alignItems: 'end' }}><div><label style={{ display: 'block', marginBottom: 8, fontSize: 14, color: '#aaa' }}>Add Athletes</label><AthleteSearchPicker athletes={athletes} value={null} onChange={(id) => addRow(id)} excludeIds={usedIds} placeholder="Search & add athlete..." /></div><div><label style={{ display: 'block', marginBottom: 8, fontSize: 14, color: '#aaa' }}>Test Date</label><input type="date" value={testDate} onChange={(e) => setTestDate(e.target.value)} style={{ width: '100%', ...iStyle }} /></div></div></div>
      {rows.length > 0 && (<div style={{ display: 'grid', gridTemplateColumns: '160px 140px 160px 100px 40px', gap: 8, padding: '0 12px', marginBottom: 8, alignItems: 'center' }}><span style={{ fontSize: 12, color: '#00d4ff', textTransform: 'uppercase', letterSpacing: 1 }}>Athlete</span><span style={{ fontSize: 12, color: '#00d4ff', textTransform: 'uppercase', letterSpacing: 1 }}>Reach</span><span style={{ fontSize: 12, color: '#00d4ff', textTransform: 'uppercase', letterSpacing: 1 }}>Touch Height</span><span style={{ fontSize: 12, color: '#00d4ff', textTransform: 'uppercase', letterSpacing: 1 }}>Result</span><span></span></div>)}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 24 }}>
        {rows.map((row, index) => { const athlete = athletes.find(a => a.id === row.athleteId); const jumpResult = getJumpResult(row); const currentPR = getPR(row.athleteId, 'approach_jump'); const isNewPR = jumpResult !== null && currentPR !== null && jumpResult > currentPR; const isFirst = jumpResult !== null && currentPR === null; return (
          <div key={row.athleteId} style={{ display: 'grid', gridTemplateColumns: '160px 140px 160px 100px 40px', gap: 8, padding: 12, borderRadius: 10, alignItems: 'center', background: row.saved ? 'rgba(0,255,136,0.08)' : 'rgba(255,255,255,0.03)', border: `1px solid ${row.saved ? 'rgba(0,255,136,0.2)' : (isNewPR || isFirst) && jumpResult ? 'rgba(255,215,0,0.3)' : 'rgba(255,255,255,0.1)'}` }}>
            <div><div style={{ fontWeight: 600, fontSize: 14 }}>{athlete?.first_name}</div><div style={{ fontSize: 11, color: '#666' }}>{athlete?.last_name}</div></div>
            <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}><input type="number" min="0" max="10" placeholder="ft" value={row.reachFeet} onChange={(e) => updateRow(index, 'reachFeet', e.target.value)} onWheel={preventScrollChange} style={{ width: 48, ...iStyle, padding: '8px 4px', fontSize: 14 }} /><span style={{ color: '#666', fontSize: 14 }}>'</span><input type="number" min="0" max="11.9" step="0.5" placeholder="in" value={row.reachInches} onChange={(e) => updateRow(index, 'reachInches', e.target.value)} onWheel={preventScrollChange} style={{ width: 48, ...iStyle, padding: '8px 4px', fontSize: 14 }} /><span style={{ color: '#666', fontSize: 14 }}>"</span></div>
            <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}><input type="number" min="0" max="12" placeholder="ft" value={row.touchFeet} onChange={(e) => updateRow(index, 'touchFeet', e.target.value)} onWheel={preventScrollChange} style={{ width: 48, ...iStyle, padding: '8px 6px' }} /><span style={{ color: '#888', fontSize: 16 }}>'</span><input type="number" min="0" max="11.9" step="0.5" placeholder="in" value={row.touchInches} onChange={(e) => updateRow(index, 'touchInches', e.target.value)} onWheel={preventScrollChange} style={{ width: 48, ...iStyle, padding: '8px 6px' }} /><span style={{ color: '#888', fontSize: 16 }}>"</span></div>
            <div style={{ textAlign: 'center' }}>{jumpResult !== null ? (<div><span style={{ fontSize: 22, fontWeight: 800, color: row.saved ? '#00ff88' : (isNewPR || isFirst) ? '#ffd700' : '#00d4ff' }}>{jumpResult}"</span>{row.saved && <span style={{ fontSize: 11, color: '#00ff88', display: 'block' }}>✓</span>}{!row.saved && isNewPR && <span style={{ fontSize: 10, color: '#ffd700', display: 'block' }}>PR!</span>}{!row.saved && isNewPR && <span style={{ fontSize: 10, color: '#888', display: 'block' }}>Old PR: {currentPR}"</span>}{!row.saved && currentPR !== null && !isNewPR && <span style={{ fontSize: 10, color: '#666', display: 'block' }}>PR: {currentPR}"</span>}</div>) : <span style={{ color: '#444' }}>—</span>}</div>
            <button onClick={() => removeRow(index)} style={{ padding: '4px 8px', background: 'rgba(255,100,100,0.15)', border: 'none', borderRadius: 4, color: '#ff6666', cursor: 'pointer', fontSize: 14 }}>×</button>
          </div>); })}
      </div>
      {readyCount > 0 && (<button onClick={saveAll} disabled={saving} style={{ width: '100%', padding: '20px 32px', background: saving ? 'rgba(255,255,255,0.1)' : 'linear-gradient(135deg, #00ff88 0%, #00cc6a 100%)', border: 'none', borderRadius: 12, color: '#0a1628', fontSize: 20, fontWeight: 800, cursor: saving ? 'default' : 'pointer', textTransform: 'uppercase', letterSpacing: 2 }}>{saving ? 'Saving...' : `Save ${readyCount} Result${readyCount !== 1 ? 's' : ''}`}</button>)}
      {savedCount > 0 && readyCount === 0 && <div style={{ textAlign: 'center', padding: 24, color: '#00ff88', fontWeight: 600 }}>All {savedCount} results saved!</div>}
      {lastSaved.length > 0 && (<div style={{ background: 'rgba(0,255,136,0.06)', border: '1px solid rgba(0,255,136,0.2)', borderRadius: 12, padding: 16, marginBottom: 24 }}>
        <div style={{ color: '#00ff88', fontWeight: 700, marginBottom: 10 }}>✓ Saved {lastSaved.length} jump{lastSaved.length !== 1 ? 's' : ''}. Add the next group above.</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>{lastSaved.map(s => (<div key={s.athleteId} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 10px', borderRadius: 8, background: 'rgba(255,255,255,0.03)' }}>
          <span style={{ fontWeight: 600 }}>{s.name}</span>
          <span style={{ textAlign: 'right' }}><span style={{ fontSize: 18, fontWeight: 800, color: s.isPR ? '#ffd700' : '#00d4ff' }}>{s.value}"</span>{s.isPR && <span style={{ fontSize: 11, color: '#ffd700', fontWeight: 700, marginLeft: 6 }}>{s.oldPR === null ? 'FIRST' : 'PR!'}</span>}{s.oldPR !== null && <span style={{ fontSize: 11, color: '#888', display: 'block' }}>{s.isPR ? 'Old PR' : 'PR'}: {s.oldPR}"</span>}</span>
        </div>))}</div>
      </div>)}
      {rows.length === 0 && lastSaved.length === 0 && <div style={{ textAlign: 'center', padding: 48, color: '#666' }}><p style={{ fontSize: 18 }}>Add athletes above to start calculating jumps.</p></div>}
    </div>
  );
}

/* ===================== ATHLETE PROFILE PAGE (PERCENTILES) ===================== */
const PCTL_SPEED_TESTS = [
  { id: '5_10_fly',  name: '5-10 Fly',  dir: 'lower' },
  { id: '10_10_fly', name: '10-10 Fly', dir: 'lower' },
  { id: '15_10_fly', name: '15-10 Fly', dir: 'lower' },
  { id: '20_10_fly', name: '20-10 Fly', dir: 'lower' },
  { id: 'max_velocity', name: 'Max Velocity', dir: 'higher' },
];
const PCTL_JUMP_TESTS = [
  { id: 'vertical_jump', name: 'Vertical Jump',  dir: 'higher' },
  { id: 'static_jump',   name: 'Static Jump',    dir: 'higher' },
  { id: 'approach_jump', name: 'Approach Jump',  dir: 'higher' },
  { id: 'broad_jump',    name: 'Broad Jump',     dir: 'higher' },
];

// Eccentric Utilization Ratio = countermovement (vertical) / static (squat) jump.
// Higher = better use of the stretch-shortening cycle / eccentric capability.
// Bands tuned for ARM-SWING testing (WS does both jumps with arms). Arm swing
// adds height to both jumps, compressing the ratio toward 1.0, so these sit
// lower than the hands-on-hips lab norms (which run ~1.0/1.1/1.2).
const eurBand = (eur) => {
  if (eur == null) return { label: '—', color: '#666' };
  if (eur < 0.98) return { label: 'Below Average', color: '#ff6666' };
  if (eur < 1.06) return { label: 'Average', color: '#FFA500' };
  if (eur < 1.12) return { label: 'Good', color: '#00ff88' };
  return { label: 'Excellent', color: '#00ffa8' };
};

// Change-of-Direction Deficit = 5-0-5 time ÷ 5-10 Fly time. Divides the turn
// drill by the athlete's own linear speed so a fast kid doesn't post a great
// 5-0-5 just for being fast — it isolates how well they actually turn. WS uses
// a 5-10 Fly split (not a 10y/10m sprint), so this ratio and its bands are
// specific to our testing and scored against OUR population. Lower = keeps more
// speed through the 180. Bands from WS youth quartiles (p25≈1.52, med≈1.57, p75≈1.62).
const codBand = (r) => {
  if (r == null) return { label: '—', color: '#666' };
  if (r < 1.52) return { label: 'Excellent', color: '#00ffa8' };
  if (r < 1.57) return { label: 'Good', color: '#00ff88' };
  if (r < 1.62) return { label: 'Average', color: '#FFA500' };
  return { label: 'Below Average', color: '#ff6666' };
};
const PCTL_COD_TESTS = [
  { id: '5_0_5', name: '5-0-5 Agility', dir: 'lower' },
  // Derived metric (5-0-5 ÷ 5-10 Fly). Not a real test in the DB — computed
  // per-athlete after PRs are loaded, then flows through the same percentile
  // machinery so it ranks, columns, and filters like any other test. Lower = better.
  { id: 'cod_deficit', name: 'CoD Deficit', dir: 'lower', derived: true },
];
const PCTL_GROUPS = [
  { id: 'speed', label: 'Speed Map',           tests: PCTL_SPEED_TESTS, accent: '#00d4ff' },
  { id: 'jumps', label: 'Jumps',               tests: PCTL_JUMP_TESTS,  accent: '#a855f7' },
  { id: 'cod',   label: 'Change of Direction', tests: PCTL_COD_TESTS,   accent: '#FFA500' },
];

// Percentile rank: how this athlete's PR compares to the gender pool.
// Returns 0–100, where 100 = best in pool. Handles ties (half-rank for equals).
const pctlRank = (value, pool, dir) => {
  if (value == null || !pool || pool.length === 0) return null;
  let better = 0, equal = 0;
  for (const v of pool) {
    if (dir === 'higher') { if (v < value) better++; else if (v === value) equal++; }
    else                  { if (v > value) better++; else if (v === value) equal++; }
  }
  return Math.round(((better + 0.5 * equal) / pool.length) * 100);
};

// Coach asked: green ≥75, yellow 50–74, red 0–49.
const pctlColor = (pct) => {
  if (pct == null) return '#666';
  if (pct >= 75) return '#00ff88';
  if (pct >= 50) return '#FFA500';
  return '#ff6666';
};

const pctlBg = (pct) => {
  const c = pctlColor(pct);
  if (c === '#666') return 'rgba(255,255,255,0.04)';
  return c + '22';
};

const genderOf = (a) => ((a && a.gender) || '').toLowerCase().startsWith('f') ? 'F' : 'M';

const bestForTest = (athleteId, testId, results, dir) => {
  const vals = results.filter(r => r.athlete_id === athleteId && r.test_id === testId)
    .map(r => parseFloat(r.converted_value))
    .filter(v => !isNaN(v));
  if (vals.length === 0) return null;
  return dir === 'higher' ? Math.max(...vals) : Math.min(...vals);
};

function AthleteProfilePage({ athletes, results, getTestById }) {
  const [mode, setMode] = useState('athlete'); // 'athlete' | 'test'
  const [selectedAthleteId, setSelectedAthleteId] = useState(null);
  const [byTestId, setByTestId] = useState('5_10_fly');
  const [byTestGender, setByTestGender] = useState('M');
  const [ageWindow, setAgeWindow] = useState('all'); // 'all' | '1' | '2' | '3'

  const youthAthletes = athletes.filter(a => (a.type || 'athlete') === 'athlete');
  const allTests = [...PCTL_SPEED_TESTS, ...PCTL_JUMP_TESTS, ...PCTL_COD_TESTS];

  // pools[testId][gender] = sorted array of PR values for that pool. Used to
  // compute every percentile in the page, so we build it once per render.
  const pools = {};
  const prByAthlete = {}; // prByAthlete[athleteId][testId] = best value
  for (const t of allTests) pools[t.id] = { M: [], F: [] };
  for (const a of youthAthletes) {
    prByAthlete[a.id] = {};
    const g = genderOf(a);
    for (const t of allTests) {
      if (t.derived) continue; // computed below from other PRs
      const pr = bestForTest(a.id, t.id, results, t.dir);
      prByAthlete[a.id][t.id] = pr;
      if (pr != null) pools[t.id][g].push(pr);
    }
    // Change-of-Direction Deficit = 5-0-5 ÷ 5-10 Fly (both now loaded above).
    const t505ForCod = prByAthlete[a.id]['5_0_5'];
    const flyForCod = prByAthlete[a.id]['5_10_fly'];
    const codVal = (t505ForCod != null && flyForCod != null && flyForCod > 0) ? t505ForCod / flyForCod : null;
    prByAthlete[a.id]['cod_deficit'] = codVal;
    if (codVal != null) pools['cod_deficit'][g].push(codVal);
  }

  // Build a comparison pool for a test: same gender, optionally limited to
  // athletes within ±windowN years of the reference athlete's age.
  const windowN = ageWindow === 'all' ? null : Number(ageWindow);
  const poolFor = (testId, g, refAge) => {
    const vals = [];
    for (const a of youthAthletes) {
      if (genderOf(a) !== g) continue;
      if (windowN != null) {
        const aa = calculateAge(a.birthday);
        if (aa == null || refAge == null || Math.abs(aa - refAge) > windowN) continue;
      }
      const v = prByAthlete[a.id] ? prByAthlete[a.id][testId] : null;
      if (v != null) vals.push(v);
    }
    return vals;
  };

  const formatPRValue = (testId, val) => {
    if (val == null) return '—';
    if (testId === 'cod_deficit') return val.toFixed(2);
    const td = getTestById ? getTestById(testId) : null;
    if (td) return formatResultWithUnit(td, val);
    return String(val);
  };

  const renderPctlBar = (pct) => {
    const safe = pct == null ? 0 : Math.max(0, Math.min(100, pct));
    const color = pctlColor(pct);
    return (
      <div style={{ width: '100%', height: 8, background: 'rgba(255,255,255,0.06)', borderRadius: 4, overflow: 'hidden', position: 'relative' }}>
        <div style={{ height: '100%', width: `${safe}%`, background: color, borderRadius: 4, transition: 'width 0.4s' }} />
      </div>
    );
  };

  const selectedAthlete = youthAthletes.find(a => a.id === selectedAthleteId);

  // -------------- BY ATHLETE -------------------
  const renderByAthlete = () => (
    <div>
      <div style={{ marginBottom: 20, maxWidth: 460 }}>
        <AthleteSearchPicker
          athletes={youthAthletes}
          value={selectedAthleteId}
          onChange={(id) => setSelectedAthleteId(id)}
          placeholder="Search athlete..."
          filterType="athlete"
        />
      </div>
      {!selectedAthlete && (
        <div style={{ textAlign: 'center', padding: 64, color: '#666' }}>
          Pick an athlete above to see their percentile profile.
        </div>
      )}
      {selectedAthlete && (() => {
        const g = genderOf(selectedAthlete);
        const age = calculateAge(selectedAthlete.birthday);
        const cohortLabel = g === 'F' ? 'female' : 'male';
        const compareText = windowN == null
          ? `all ${cohortLabel} youth athletes`
          : (age == null ? `${cohortLabel} youth (age unknown — showing all ages)` : `${cohortLabel} youth within ±${windowN} yr of age ${age}`);
        // Eccentric Utilization Ratio = countermovement (vertical) / static jump.
        const vj = prByAthlete[selectedAthlete.id] ? prByAthlete[selectedAthlete.id].vertical_jump : null;
        const sj = prByAthlete[selectedAthlete.id] ? prByAthlete[selectedAthlete.id].static_jump : null;
        const eur = (vj != null && sj != null && sj > 0) ? vj / sj : null;
        const band = eurBand(eur);
        // Gym percentile of EUR within the comparison pool.
        const eurPool = [];
        for (const a of youthAthletes) {
          if (genderOf(a) !== g) continue;
          if (windowN != null) { const aa = calculateAge(a.birthday); if (aa == null || age == null || Math.abs(aa - age) > windowN) continue; }
          const pv = prByAthlete[a.id] ? prByAthlete[a.id].vertical_jump : null;
          const ps = prByAthlete[a.id] ? prByAthlete[a.id].static_jump : null;
          if (pv != null && ps != null && ps > 0) eurPool.push(pv / ps);
        }
        const eurPct = eur != null ? pctlRank(eur, eurPool, 'higher') : null;
        // Change-of-Direction Deficit = 5-0-5 ÷ 5-10 Fly (speed-adjusted agility).
        const t505 = prByAthlete[selectedAthlete.id] ? prByAthlete[selectedAthlete.id]['5_0_5'] : null;
        const fly  = prByAthlete[selectedAthlete.id] ? prByAthlete[selectedAthlete.id]['5_10_fly'] : null;
        const codDef = (t505 != null && fly != null && fly > 0) ? t505 / fly : null;
        const codBnd = codBand(codDef);
        const codPool = [];
        for (const a of youthAthletes) {
          if (genderOf(a) !== g) continue;
          if (windowN != null) { const aa = calculateAge(a.birthday); if (aa == null || age == null || Math.abs(aa - age) > windowN) continue; }
          const p5 = prByAthlete[a.id] ? prByAthlete[a.id]['5_0_5'] : null;
          const pf = prByAthlete[a.id] ? prByAthlete[a.id]['5_10_fly'] : null;
          if (p5 != null && pf != null && pf > 0) codPool.push(p5 / pf);
        }
        const codPct = codDef != null ? pctlRank(codDef, codPool, 'lower') : null;
        return (
          <div>
            <div style={{ marginBottom: 20, padding: 20, background: 'rgba(255,255,255,0.03)', borderRadius: 12, border: '1px solid rgba(255,255,255,0.1)' }}>
              <h2 style={{ margin: 0, fontFamily: "'Archivo Black', sans-serif", fontSize: 26 }}>{selectedAthlete.first_name} {selectedAthlete.last_name}</h2>
              <p style={{ margin: '6px 0 0 0', color: '#888', fontSize: 13 }}>
                {selectedAthlete.gender}{age != null ? ` · ${age} yrs` : ''} · Compared against {compareText}
              </p>
            </div>

            {/* Age comparison toggle */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 20, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, color: '#888', textTransform: 'uppercase', letterSpacing: 1 }}>Compare vs</span>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {[['all', 'All ages'], ['1', '±1 yr'], ['2', '±2 yr'], ['3', '±3 yr']].map(([v, l]) => (
                  <button key={v} onClick={() => setAgeWindow(v)} style={{ padding: '8px 14px', background: ageWindow === v ? 'linear-gradient(135deg, #00d4ff 0%, #0099cc 100%)' : 'rgba(255,255,255,0.05)', border: 'none', borderRadius: 6, color: ageWindow === v ? '#0a1628' : '#aaa', fontWeight: ageWindow === v ? 700 : 500, cursor: 'pointer', fontSize: 13 }}>{l}</button>
                ))}
              </div>
            </div>

            {/* Eccentric Capability (EUR) */}
            <div style={{ background: 'rgba(0,255,168,0.05)', borderRadius: 12, padding: 20, marginBottom: 20, border: '1px solid rgba(0,255,168,0.25)' }}>
              <h3 style={{ margin: '0 0 12px 0', fontSize: 13, color: '#00ffa8', textTransform: 'uppercase', letterSpacing: 2, fontWeight: 700 }}>Eccentric Capability</h3>
              {eur != null ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 24, flexWrap: 'wrap' }}>
                  <div>
                    <div style={{ fontSize: 44, fontWeight: 900, fontFamily: "'Archivo Black', sans-serif", color: band.color, lineHeight: 1 }}>{eur.toFixed(2)}</div>
                    <div style={{ fontSize: 12, color: band.color, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 1, marginTop: 4 }}>{band.label}</div>
                  </div>
                  <div style={{ fontSize: 13, color: '#aaa', lineHeight: 1.6 }}>
                    Vertical (CMJ) {formatPRValue('vertical_jump', vj)} ÷ Static {formatPRValue('static_jump', sj)}<br />
                    {eurPct != null && eurPool.length >= 3 ? <span style={{ color: pctlColor(eurPct) }}>{eurPct}th percentile</span> : <span style={{ color: '#666' }}>not enough peers to rank</span>}
                    <span style={{ color: '#666' }}> · how well he reuses the countermovement (bands set for arm-swing testing)</span>
                  </div>
                </div>
              ) : (
                <div style={{ fontSize: 13, color: '#888' }}>
                  Log both a <strong>Vertical Jump</strong> and a <strong>Static Jump</strong> for this athlete to unlock their eccentric score.
                  {vj != null && sj == null && ' (Static Jump missing.)'}
                  {vj == null && sj != null && ' (Vertical Jump missing.)'}
                </div>
              )}
            </div>

            {/* Change-of-Direction Deficit (5-0-5 ÷ 5-10 Fly) */}
            <div style={{ background: 'rgba(255,165,0,0.05)', borderRadius: 12, padding: 20, marginBottom: 20, border: '1px solid rgba(255,165,0,0.25)' }}>
              <h3 style={{ margin: '0 0 12px 0', fontSize: 13, color: '#FFA500', textTransform: 'uppercase', letterSpacing: 2, fontWeight: 700 }}>Change-of-Direction Deficit</h3>
              {codDef != null ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 24, flexWrap: 'wrap' }}>
                  <div>
                    <div style={{ fontSize: 44, fontWeight: 900, fontFamily: "'Archivo Black', sans-serif", color: codBnd.color, lineHeight: 1 }}>{codDef.toFixed(2)}</div>
                    <div style={{ fontSize: 12, color: codBnd.color, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 1, marginTop: 4 }}>{codBnd.label}</div>
                  </div>
                  <div style={{ fontSize: 13, color: '#aaa', lineHeight: 1.6 }}>
                    5-0-5 {formatPRValue('5_0_5', t505)} ÷ 5-10 Fly {formatPRValue('5_10_fly', fly)}<br />
                    {codPct != null && codPool.length >= 3 ? <span style={{ color: pctlColor(codPct) }}>{codPct}th percentile</span> : <span style={{ color: '#666' }}>not enough peers to rank</span>}
                    <span style={{ color: '#666' }}> · how little speed is lost in the 180° turn — lower is better, scored on our 5-10 Fly (not a 10y sprint)</span>
                  </div>
                </div>
              ) : (
                <div style={{ fontSize: 13, color: '#888' }}>
                  Log both a <strong>5-0-5</strong> and a <strong>5-10 Fly</strong> for this athlete to unlock their change-of-direction deficit.
                  {t505 != null && fly == null && ' (5-10 Fly missing.)'}
                  {t505 == null && fly != null && ' (5-0-5 missing.)'}
                </div>
              )}
            </div>

            {PCTL_GROUPS.map(grp => (
              <div key={grp.id} style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: 24, marginBottom: 20, border: '1px solid rgba(255,255,255,0.1)' }}>
                <h3 style={{ margin: '0 0 16px 0', fontSize: 13, color: grp.accent, textTransform: 'uppercase', letterSpacing: 2, fontWeight: 700 }}>{grp.label}</h3>
                <div style={{ display: 'grid', gap: 14 }}>
                  {grp.tests.map(t => {
                    const pr = prByAthlete[selectedAthlete.id] ? prByAthlete[selectedAthlete.id][t.id] : null;
                    const pool = poolFor(t.id, g, age);
                    const pct = pctlRank(pr, pool, t.dir);
                    return (
                      <div key={t.id} style={{ display: 'grid', gridTemplateColumns: '160px 1fr 70px 80px 60px', alignItems: 'center', gap: 12 }}>
                        <div style={{ fontSize: 14, color: '#ddd', fontWeight: 600 }}>{t.name}</div>
                        <div>{renderPctlBar(pct)}</div>
                        <div style={{ fontSize: 16, fontWeight: 800, color: pctlColor(pct), textAlign: 'right' }}>
                          {pct != null ? `${pct}%` : '—'}
                        </div>
                        <div style={{ fontSize: 13, color: '#aaa', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                          {formatPRValue(t.id, pr)}
                        </div>
                        <div style={{ fontSize: 10, color: '#666', textAlign: 'right' }}>
                          {pool.length > 0 ? `n=${pool.length}` : '—'}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
            <div style={{ fontSize: 11, color: '#666', marginTop: 8 }}>
              Green ≥ 75th percentile · Yellow 50–74th · Red below 50th. Pool size n is the number of {compareText} with a recorded result for that test.{windowN != null ? ' Loosen the age window if n gets too small to be meaningful.' : ''}
            </div>
          </div>
        );
      })()}
    </div>
  );

  // -------------- BY TEST -------------------
  const renderByTest = () => {
    // All 9 tests shown side-by-side regardless of group. The coach asked
    // to see speed + jumps + COD in one table — picking a group up front
    // was extra friction once you'd used the page for two seconds.
    const allTests = [...PCTL_SPEED_TESTS, ...PCTL_JUMP_TESTS, ...PCTL_COD_TESTS];
    const groupOf = (testId) => PCTL_GROUPS.find(g => g.tests.some(t => t.id === testId)) || PCTL_GROUPS[0];
    const rankTest = allTests.find(t => t.id === byTestId) || allTests[0];
    const rankGroup = groupOf(rankTest.id);

    // Athletes who have a result on the ranking test, in the chosen gender.
    const rows = youthAthletes
      .filter(a => genderOf(a) === byTestGender)
      .map(a => {
        const pcts = {};
        let primaryPR = null, primaryPct = null;
        allTests.forEach(t => {
          const pr = prByAthlete[a.id] ? prByAthlete[a.id][t.id] : null;
          const pct = pctlRank(pr, pools[t.id][byTestGender], t.dir);
          pcts[t.id] = { pr, pct };
          if (t.id === rankTest.id) { primaryPR = pr; primaryPct = pct; }
        });
        return { athlete: a, pcts, primaryPR, primaryPct };
      })
      .filter(r => r.primaryPR != null)
      .sort((a, b) => (b.primaryPct ?? -1) - (a.primaryPct ?? -1));

    const pillBtn = (active, accent) => ({
      padding: '8px 14px',
      background: active ? `linear-gradient(135deg, ${accent} 0%, ${accent}cc 100%)` : 'rgba(255,255,255,0.05)',
      border: 'none', borderRadius: 6,
      color: active ? '#0a1628' : '#aaa',
      fontWeight: active ? 700 : 500, cursor: 'pointer', fontSize: 13,
    });

    // Grid: # | Athlete | [9 test cols]. Ranking col gets 105px, others 76px.
    const colWidths = `36px minmax(160px, 1fr) ${allTests.map(t => t.id === rankTest.id ? '105px' : '76px').join(' ')}`;

    return (
      <div>
        <div style={{ display: 'flex', gap: 16, marginBottom: 16, flexWrap: 'wrap', alignItems: 'center' }}>
          <div>
            <div style={{ fontSize: 11, color: '#888', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 4 }}>Rank by</div>
            <select value={byTestId} onChange={(e) => setByTestId(e.target.value)} style={{ padding: '10px 14px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 6, color: '#fff', fontSize: 14 }}>
              {PCTL_GROUPS.map(g => (
                <optgroup key={g.id} label={g.label}>
                  {g.tests.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                </optgroup>
              ))}
            </select>
          </div>
          <div>
            <div style={{ fontSize: 11, color: '#888', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 4 }}>Gender</div>
            <div style={{ display: 'flex', gap: 6 }}>
              {['M','F'].map(g => (
                <button key={g} onClick={() => setByTestGender(g)} style={pillBtn(byTestGender === g, rankGroup.accent)}>{g === 'M' ? 'Male' : 'Female'}</button>
              ))}
            </div>
          </div>
        </div>
        {rows.length === 0 ? (
          <div style={{ textAlign: 'center', padding: 48, color: '#666' }}>No {byTestGender === 'M' ? 'male' : 'female'} youth athletes have a recorded {rankTest.name} result yet.</div>
        ) : (
          <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 12, border: '1px solid rgba(255,255,255,0.1)', overflow: 'auto' }}>
            {/* Group band — shows which columns belong to Speed/Jumps/COD */}
            <div style={{ display: 'grid', gridTemplateColumns: colWidths, padding: '8px 16px 0 16px', minWidth: 'fit-content' }}>
              <div></div>
              <div></div>
              {allTests.map((t, idx) => {
                const g = groupOf(t.id);
                const prev = idx > 0 ? groupOf(allTests[idx - 1].id) : null;
                const isFirstInGroup = !prev || prev.id !== g.id;
                return (
                  <div key={t.id} style={{ textAlign: 'center', fontSize: 9, fontWeight: 700, letterSpacing: 1.5, color: g.accent, textTransform: 'uppercase', opacity: isFirstInGroup ? 1 : 0.35 }}>
                    {isFirstInGroup ? g.label.toUpperCase() : '·'}
                  </div>
                );
              })}
            </div>
            {/* Column headers */}
            <div style={{ display: 'grid', gridTemplateColumns: colWidths, fontSize: 11, color: '#888', textTransform: 'uppercase', letterSpacing: 1, padding: '6px 16px 12px 16px', borderBottom: '1px solid rgba(255,255,255,0.08)', minWidth: 'fit-content' }}>
              <div>#</div>
              <div>Athlete</div>
              {allTests.map(t => {
                const g = groupOf(t.id);
                const isRank = t.id === rankTest.id;
                return (
                  <div key={t.id} style={{ textAlign: 'center', color: isRank ? g.accent : '#999', fontWeight: isRank ? 800 : 600, fontSize: isRank ? 12 : 10 }}>
                    {t.name}{isRank ? ' ▼' : ''}
                  </div>
                );
              })}
            </div>
            {/* Rows */}
            {rows.map((row, idx) => (
              <div key={row.athlete.id} style={{ display: 'grid', gridTemplateColumns: colWidths, padding: '10px 16px', borderBottom: '1px solid rgba(255,255,255,0.05)', alignItems: 'center', minWidth: 'fit-content' }}>
                <div style={{ color: '#666', fontWeight: 600, fontSize: 13 }}>{idx + 1}</div>
                <div>
                  <div style={{ fontWeight: 700, fontSize: 14 }}>{row.athlete.first_name} {row.athlete.last_name}</div>
                  <div style={{ fontSize: 11, color: '#666' }}>{calculateAge(row.athlete.birthday) != null ? `${calculateAge(row.athlete.birthday)} yrs` : ''}</div>
                </div>
                {allTests.map(t => {
                  const cell = row.pcts[t.id];
                  const pct = cell.pct;
                  const isRank = t.id === rankTest.id;
                  return (
                    <div key={t.id} style={{ textAlign: 'center', padding: '6px 2px', margin: '0 3px', background: pctlBg(pct), borderRadius: 6, border: isRank ? `1px solid ${pctlColor(pct)}55` : '1px solid transparent' }}>
                      <div style={{ fontSize: isRank ? 16 : 13, fontWeight: 800, color: pctlColor(pct), lineHeight: 1.1 }}>
                        {pct != null ? `${pct}` : '—'}
                      </div>
                      <div style={{ fontSize: 9, color: '#888', marginTop: 2 }}>
                        {formatPRValue(t.id, cell.pr)}
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}
        <div style={{ fontSize: 11, color: '#666', marginTop: 12 }}>
          Numbers shown are percentile ranks (0–99) against {byTestGender === 'M' ? 'male' : 'female'} youth athletes at the gym. Green ≥ 75th, yellow 50–74th, red below 50th. Best PR shown below each percentile. Scroll horizontally on phone to see all columns.
        </div>
      </div>
    );
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 style={{ margin: 0, fontFamily: "'Archivo Black', sans-serif", fontSize: 32 }}>Profile</h1>
          <p style={{ margin: '4px 0 0 0', color: '#888', fontSize: 13 }}>Percentile rank against the gym's own youth athlete data.</p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={() => setMode('athlete')} style={{ padding: '10px 18px', background: mode === 'athlete' ? 'linear-gradient(135deg, #00d4ff 0%, #0099cc 100%)' : 'rgba(255,255,255,0.05)', border: 'none', borderRadius: 6, color: mode === 'athlete' ? '#0a1628' : '#aaa', fontWeight: mode === 'athlete' ? 700 : 500, cursor: 'pointer', fontSize: 13 }}>By Athlete</button>
          <button onClick={() => setMode('test')} style={{ padding: '10px 18px', background: mode === 'test' ? 'linear-gradient(135deg, #00d4ff 0%, #0099cc 100%)' : 'rgba(255,255,255,0.05)', border: 'none', borderRadius: 6, color: mode === 'test' ? '#0a1628' : '#aaa', fontWeight: mode === 'test' ? 700 : 500, cursor: 'pointer', fontSize: 13 }}>By Test</button>
        </div>
      </div>
      {mode === 'athlete' ? renderByAthlete() : renderByTest()}
    </div>
  );
}

/* ===================== RECORD BOARD ===================== */
function RecordBoardPage({ athletes, results, testDefs, getTestById, autoTvMode, kiosk }) {
  const [section, setSection] = useState('boys');
  const [autoSwitch, setAutoSwitch] = useState(false);
  const [tvMode, setTvMode] = useState(false);
  // Wall-display deep link: auto-enter TV mode on load, and keep the URL pointed at
  // this view so a reload/power-cycle returns straight to the record board.
  useEffect(() => { if (autoTvMode) { setAutoSwitch(true); setTvMode(true); } }, [autoTvMode]);
  useEffect(() => { if (kiosk && tvMode) { try { window.history.replaceState(null, '', '?tv=records'); } catch {} } }, [kiosk, tvMode]);

  const boardSpeed = testDefs.filter(t => t.show_on_record_board && t.record_board_section === 'speed' && t.active);
  const boardStrength = testDefs.filter(t => t.show_on_record_board && t.record_board_section === 'strength' && t.active);
  const boardAdult = testDefs.filter(t => t.show_on_adult_board && t.active);

  const EXCLUDED = ['matt secrest'];

  const getAgeAtTest = (birthday, testDate) => {
    if (!birthday || !testDate) return null;
    const b = new Date(String(birthday).slice(0, 10) + 'T00:00:00'); const t = new Date(testDate);
    let age = t.getFullYear() - b.getFullYear();
    if (t.getMonth() < b.getMonth() || (t.getMonth() === b.getMonth() && t.getDate() < b.getDate())) age--;
    return age;
  };

  const ROLLUP_MAP = {
    '_overhead_rollup': ['press', 'push_press', 'jerk', 'overhead'],
    '_squat_rollup': ['back_squat', 'front_squat'],
  };

  const getRollupBest = (athleteId, rollupIds) => {
    const vals = results.filter(r => r.athlete_id === athleteId && rollupIds.includes(r.test_id)).map(r => parseFloat(r.converted_value || r.raw_value)).filter(v => !isNaN(v));
    return vals.length > 0 ? Math.max(...vals) : null;
  };

  const formatBoardValue = (testDef, value) => {
    const fmt = testDef.record_board_format;
    if (fmt === 'feetinches') return formatFeetInches(value);
    if (fmt === 'rowtime') return formatRowTime(value);
    if (fmt === 'fixed1') return value.toFixed(1);
    if (fmt === 'fixed2') return value.toFixed(2);
    return Math.round(value);
  };

  const buildRecords = (tests, genderFilter) => {
    const athleteMap = {}; athletes.forEach(a => { athleteMap[a.id] = a; });
    const records = {};
    tests.forEach(test => {
      records[test.id] = { hs: [], ms: [] };
      const rollupIds = ROLLUP_MAP[test.id];
      if (rollupIds) {
        athletes.forEach(a => {
          if (a.type === 'adult' || a.type === 'club') return;
          const fullName = `${(a.first_name || '').trim()} ${(a.last_name || '').trim()}`.toLowerCase();
          if (EXCLUDED.includes(fullName)) return;
          const g = (a.gender || '').toLowerCase();
          // Boys' board is open: a girl whose mark earns a top-5 spot shows there too. Girls' board stays girls only.
          const isGirl = g.startsWith('f');
          if (genderFilter !== 'boys' && !isGirl) return;
          const girlOnBoys = genderFilter === 'boys' && isGirl;
          const best = getRollupBest(a.id, rollupIds);
          if (best === null) return;
          const entry = { name: `${a.first_name} ${(a.last_name || '').charAt(0)}`, value: best, girlOnBoys };
          records[test.id]['hs'].push(entry);
          const rollupResults = results.filter(r => r.athlete_id === a.id && rollupIds.includes(r.test_id));
          const firstDate = rollupResults.length > 0 ? rollupResults.sort((x, y) => new Date(x.test_date) - new Date(y.test_date))[0].test_date : null;
          const age = firstDate ? getAgeAtTest(a.birthday, firstDate) : null;
          if (age !== null && age < 15) records[test.id]['ms'].push(entry);
        });
      } else {
        results.forEach(r => {
          if (r.test_id !== test.id) return;
          const a = athleteMap[r.athlete_id]; if (!a || a.type === 'adult' || a.type === 'club') return;
          const fullName = `${(a.first_name || '').trim()} ${(a.last_name || '').trim()}`.toLowerCase();
          if (EXCLUDED.includes(fullName)) return;
          const g = (a.gender || '').toLowerCase();
          // Boys' board is open: a girl whose mark earns a top-5 spot shows there too. Girls' board stays girls only.
          const isGirl = g.startsWith('f');
          if (genderFilter !== 'boys' && !isGirl) return;
          const girlOnBoys = genderFilter === 'boys' && isGirl;
          const val = parseFloat(r.converted_value || r.raw_value); if (isNaN(val)) return;
          const age = getAgeAtTest(a.birthday, r.test_date);
          const isMSAge = age !== null && age < 15;
          const entry = { name: `${a.first_name} ${(a.last_name || '').charAt(0)}`, value: val, estimated: !!r.estimated, girlOnBoys };
          records[test.id]['hs'].push(entry);
          if (isMSAge) records[test.id]['ms'].push(entry);
        });
      }
      ['hs', 'ms'].forEach(cat => {
        records[test.id][cat].sort((a, b) => test.direction === 'lower' ? a.value - b.value : b.value - a.value);
        const seen = new Set();
        records[test.id][cat] = records[test.id][cat].filter(r => { if (seen.has(r.name)) return false; seen.add(r.name); return true; }).slice(0, 5);
      });
    });
    return records;
  };

  const buildAdultRecords = (test, genderFilter) => {
    const adultAthletes = athletes.filter(a => a.type === 'adult');
    const entries = [];
    const rollupIds = ROLLUP_MAP[test.id];
    adultAthletes.forEach(a => {
      const g = (a.gender || '').toLowerCase();
      const matches = genderFilter === 'men' ? !g.startsWith('f') : g.startsWith('f');
      if (!matches) return;
      let best = null, bestEst = false;
      const rows = rollupIds
        ? results.filter(r => r.athlete_id === a.id && rollupIds.includes(r.test_id))
        : results.filter(r => r.athlete_id === a.id && r.test_id === test.id);
      const dirHigher = rollupIds ? true : test.direction === 'higher';
      rows.forEach(r => {
        const v = parseFloat(r.converted_value); if (isNaN(v)) return;
        if (best === null || (dirHigher ? v > best : v < best)) { best = v; bestEst = !!r.estimated; }
      });
      if (best !== null) entries.push({ name: `${a.first_name} ${(a.last_name || '').charAt(0)}.`, value: best, estimated: bestEst });
    });
    entries.sort((a, b) => test.direction === 'higher' ? b.value - a.value : a.value - b.value);
    const seen = new Set();
    return entries.filter(e => { if (seen.has(e.name)) return false; seen.add(e.name); return true; }).slice(0, 5);
  };

  const SECTIONS = ['boys', 'girls', 'adults'];
  const speedRecords = buildRecords(boardSpeed, section);
  const strengthRecords = buildRecords(boardStrength, section);

  useEffect(() => { if (!autoSwitch) return; const interval = setInterval(() => setSection(s => { const i = SECTIONS.indexOf(s); return SECTIONS[(i + 1) % SECTIONS.length]; }), 60000); return () => clearInterval(interval); }, [autoSwitch]);

  const wakeLockRef = useRef(null);
  useEffect(() => { if (!tvMode) { if (wakeLockRef.current) { wakeLockRef.current.release().catch(() => {}); wakeLockRef.current = null; } return; } const req = async () => { try { if ('wakeLock' in navigator) { wakeLockRef.current = await navigator.wakeLock.request('screen'); } } catch {} }; req(); const h = () => { if (document.visibilityState === 'visible') req(); }; document.addEventListener('visibilitychange', h); return () => { document.removeEventListener('visibilitychange', h); if (wakeLockRef.current) { wakeLockRef.current.release().catch(() => {}); } }; }, [tvMode]);

  const tvContentRef = useRef(null); const tvContainerRef = useRef(null); const [tvScale, setTvScale] = useState(1);
  useEffect(() => { if (!tvMode) return; const recalc = () => { const content = tvContentRef.current; const container = tvContainerRef.current; if (!content || !container) return; content.style.transform = 'none'; content.style.width = container.clientWidth + 'px'; const naturalH = content.scrollHeight; const availH = container.clientHeight; const scale = Math.min(availH / naturalH, 1); setTvScale(scale); content.style.width = (container.clientWidth / scale) + 'px'; content.style.transform = `scale(${scale})`; }; const timer = setTimeout(recalc, 50); window.addEventListener('resize', recalc); return () => { clearTimeout(timer); window.removeEventListener('resize', recalc); }; }, [tvMode, section]);

  useEffect(() => { if (!tvMode) return; const keepAlive = setInterval(() => { document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: Math.floor(Math.random() * 1920), clientY: Math.floor(Math.random() * 1080) })); }, 600000); return () => clearInterval(keepAlive); }, [tvMode]);

  const renderTestCard = (test, records, isTv) => {
    const hs = records[test.id]?.hs || []; const ms = records[test.id]?.ms || [];
    const renderRows = (list) => list.length > 0 ? list.map((r, i) => (<div key={i} style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 6px', margin: '2px 0', borderRadius: 4, ...(i === 0 ? { background: 'linear-gradient(90deg, rgba(200,150,62,0.3) 0%, rgba(200,150,62,0.05) 100%)', borderLeft: '3px solid #C8963E' } : {}) }}><span style={{ fontWeight: 600, fontSize: isTv ? 13 : 14, color: i === 0 ? '#C8963E' : '#e8e8e8' }}>{formatBoardValue(test, r.value)}{r.estimated && <span style={{ fontSize: 9, color: '#FFA500', fontWeight: 700, marginLeft: 4, verticalAlign: 'top' }}>est</span>}</span><span style={{ color: r.girlOnBoys ? '#ff6ec7' : '#888', fontSize: isTv ? 12 : 13, maxWidth: 80, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name}</span></div>)) : <div style={{ color: '#444', textAlign: 'center', fontSize: 13, padding: 4 }}>—</div>;
    return (<div key={test.id} style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: isTv ? 10 : 12, border: '1px solid rgba(255,255,255,0.1)' }}><div style={{ textAlign: 'center', fontSize: isTv ? 15 : 16, fontWeight: 700, paddingBottom: 8, marginBottom: 8, borderBottom: '2px solid #C8963E', letterSpacing: 1 }}>{test.name}</div><div style={{ fontSize: 11, color: '#00d4ff', textAlign: 'center', fontWeight: 700, letterSpacing: 1, marginBottom: 4 }}>15+</div>{renderRows(hs)}<div style={{ fontSize: 11, color: '#00d4ff', textAlign: 'center', fontWeight: 700, letterSpacing: 1, marginTop: 8, marginBottom: 4 }}>14 & UNDER</div>{renderRows(ms)}</div>);
  };

  const gold = '#C8963E'; const rankColors = [gold, '#A0A0B0', '#A0622A', '#888', '#666']; const rankLabels = ['1st', '2nd', '3rd', '4th', '5th'];

  const renderAdultCard = (test, isTv) => {
    const men = buildAdultRecords(test, 'men'); const women = buildAdultRecords(test, 'women');
    const renderRows = (list) => list.length > 0 ? list.map((r, i) => (<div key={i} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '3px 4px', margin: '2px 0', borderRadius: 4, background: i === 0 ? 'rgba(200,150,62,0.12)' : 'transparent' }}><span style={{ fontSize: 10, fontWeight: 700, color: rankColors[i], width: 24, textAlign: 'center' }}>{rankLabels[i]}</span><span style={{ flex: 1, fontSize: isTv ? 12 : 13, color: i === 0 ? '#e8e8e8' : '#aaa', fontWeight: i === 0 ? 600 : 400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name}</span><span style={{ fontSize: isTv ? 12 : 13, fontWeight: 700, color: rankColors[i], whiteSpace: 'nowrap' }}>{formatBoardValue(test, r.value)}{test.record_board_format === 'round' ? ' ' + (test.display_unit || test.unit) : ''}{r.estimated && <span style={{ fontSize: 9, color: '#FFA500', fontWeight: 700, marginLeft: 4, verticalAlign: 'top' }}>est</span>}</span></div>)) : <div style={{ color: '#444', textAlign: 'center', fontSize: 12, padding: '4px 0' }}>—</div>;
    return (<div key={test.id} style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: isTv ? 10 : 12, border: '1px solid rgba(200,150,62,0.2)' }}><div style={{ textAlign: 'center', fontSize: isTv ? 13 : 15, fontWeight: 700, paddingBottom: 8, marginBottom: 8, borderBottom: `2px solid ${gold}`, letterSpacing: 1, textTransform: 'uppercase' }}>{test.name}</div><div style={{ fontSize: 10, color: '#FFA500', textAlign: 'center', fontWeight: 700, letterSpacing: 1, marginBottom: 4 }}>MEN</div>{renderRows(men)}<div style={{ fontSize: 10, color: '#FFA500', textAlign: 'center', fontWeight: 700, letterSpacing: 1, marginTop: 8, marginBottom: 4 }}>WOMEN</div>{renderRows(women)}</div>);
  };

  const sectionLabels = { boys: 'BOYS RECORDS', girls: 'GIRLS RECORDS', adults: 'ADULT RECORDS' };
  const sectionColors = { boys: '#00d4ff', girls: '#ff6ec7', adults: '#C8963E' };

  if (tvMode) {
    return (
      <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: '#0a1628', zIndex: 9999, padding: '8px 6px', overflow: 'hidden', height: '100vh', display: 'flex', flexDirection: 'column' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, paddingBottom: 6, borderBottom: `4px solid ${sectionColors[section]}` }}><div style={{ fontSize: 20, fontWeight: 700, color: '#00d4ff', letterSpacing: 3, fontFamily: "'Archivo Black', sans-serif" }}>WILMINGTON STRENGTH</div><div style={{ fontSize: 32, fontWeight: 700, letterSpacing: 4, color: sectionColors[section] }}>{sectionLabels[section]}</div><button onClick={() => setTvMode(false)} style={{ padding: '8px 16px', background: 'rgba(255,255,255,0.1)', border: '1px solid #666', borderRadius: 6, color: '#888', cursor: 'pointer', fontSize: 12 }}>EXIT TV</button></div>
        <div ref={tvContainerRef} style={{ flex: 1, overflow: 'hidden', position: 'relative' }}>
          <div ref={tvContentRef} style={{ transformOrigin: 'top left', transform: `scale(${tvScale})` }}>
            {section !== 'adults' && (<><div style={{ fontSize: 20, color: '#00d4ff', letterSpacing: 3, borderLeft: '4px solid #00d4ff', paddingLeft: 10, marginBottom: 8 }}>SPEED & POWER</div><div style={{ display: 'grid', gridTemplateColumns: `repeat(${boardSpeed.length}, 1fr)`, gap: 8, marginBottom: 10 }}>{boardSpeed.map(t => renderTestCard(t, speedRecords, true))}</div><div style={{ fontSize: 20, color: '#00d4ff', letterSpacing: 3, borderLeft: '4px solid #00d4ff', paddingLeft: 10, marginBottom: 8 }}>STRENGTH</div><div style={{ display: 'grid', gridTemplateColumns: `repeat(${boardStrength.length}, 1fr)`, gap: 8 }}>{boardStrength.map(t => renderTestCard(t, strengthRecords, true))}</div></>)}
            {section === 'adults' && (<div style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.min(boardAdult.length, 5)}, 1fr)`, gap: 10 }}>{boardAdult.map(t => renderAdultCard(t, true))}</div>)}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24, flexWrap: 'wrap', gap: 12 }}><div><h1 style={{ fontFamily: "'Archivo Black', sans-serif", fontSize: 32, marginBottom: 8 }}>Record Board</h1><p style={{ color: '#888' }}>Top 5 all-time records</p></div><div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}><button onClick={() => setAutoSwitch(a => !a)} style={{ padding: '10px 20px', background: autoSwitch ? 'rgba(0,255,136,0.15)' : 'rgba(255,255,255,0.05)', border: `2px solid ${autoSwitch ? '#00ff88' : '#666'}`, borderRadius: 6, color: autoSwitch ? '#00ff88' : '#888', cursor: 'pointer', fontWeight: 600, fontSize: 14 }}>{autoSwitch ? 'Pause Auto' : 'Auto (60s)'}</button><button onClick={() => { setAutoSwitch(true); setTvMode(true); }} style={{ padding: '10px 20px', background: 'linear-gradient(135deg, #C8963E 0%, #A87A2E 100%)', border: 'none', borderRadius: 6, color: '#fff', cursor: 'pointer', fontWeight: 700, fontSize: 14, letterSpacing: 1 }}>TV Mode</button></div></div>
      <div style={{ display: 'flex', gap: 0, marginBottom: 28, borderRadius: 10, overflow: 'hidden', border: '1px solid rgba(255,255,255,0.1)', width: 'fit-content' }}>{[{ id: 'boys', label: 'Boys', color: '#00d4ff' }, { id: 'girls', label: 'Girls', color: '#ff6ec7' }, { id: 'adults', label: 'Adults', color: '#C8963E' }].map(s => (<button key={s.id} onClick={() => setSection(s.id)} style={{ padding: '14px 36px', background: section === s.id ? 'rgba(255,255,255,0.08)' : 'transparent', border: 'none', borderBottom: section === s.id ? `3px solid ${s.color}` : '3px solid transparent', color: section === s.id ? s.color : '#666', fontWeight: section === s.id ? 700 : 400, cursor: 'pointer', fontSize: 16, fontFamily: "'Archivo Black', sans-serif", letterSpacing: 1, textTransform: 'uppercase' }}>{s.label}</button>))}</div>
      <div style={{ fontSize: 32, fontWeight: 700, marginBottom: 24, letterSpacing: 4, fontFamily: "'Archivo Black', sans-serif", color: sectionColors[section] }}>{sectionLabels[section]}</div>
      {section !== 'adults' && (<><div style={{ marginBottom: 24 }}><div style={{ fontSize: 14, color: '#00d4ff', letterSpacing: 3, borderLeft: '4px solid #00d4ff', paddingLeft: 12, marginBottom: 12, textTransform: 'uppercase' }}>Speed & Power</div><div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>{boardSpeed.map(t => renderTestCard(t, speedRecords, false))}</div></div><div><div style={{ fontSize: 14, color: '#00d4ff', letterSpacing: 3, borderLeft: '4px solid #00d4ff', paddingLeft: 12, marginBottom: 12, textTransform: 'uppercase' }}>Strength</div><div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>{boardStrength.map(t => renderTestCard(t, strengthRecords, false))}</div></div></>)}
      {section === 'adults' && (<div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 16 }}>{boardAdult.map(t => renderAdultCard(t, false))}</div>)}
    </div>
  );
}

/* ===================== TEST SETTINGS PAGE ===================== */
function TestSettingsPage({ testDefs, setTestDefs, showNotification }) {
  const [editingTest, setEditingTest] = useState(null); const [showAddForm, setShowAddForm] = useState(false);
  const [formId, setFormId] = useState(''); const [formName, setFormName] = useState(''); const [formUnit, setFormUnit] = useState('sec');
  const [formDirection, setFormDirection] = useState('lower'); const [formCategory, setFormCategory] = useState('speed');
  const [formCategoryLabel, setFormCategoryLabel] = useState('Speed & Acceleration'); const [formDisplayUnit, setFormDisplayUnit] = useState('');
  const [formAllowKg, setFormAllowKg] = useState(false); const [formFeetInches, setFormFeetInches] = useState(false);
  const [formRowTime, setFormRowTime] = useState(false); const [formAthleteType, setFormAthleteType] = useState('athlete');
  const [formShowOnBoard, setFormShowOnBoard] = useState(false); const [formBoardSection, setFormBoardSection] = useState('');
  const [formBoardFormat, setFormBoardFormat] = useState('fixed2');
  const categoryLabels = { speed: 'Speed & Acceleration', agility: 'Change of Direction', power: 'Power', strength: 'Strength', conditioning: 'Conditioning', body_comp: 'Body Composition' };
  const resetForm = () => { setFormId(''); setFormName(''); setFormUnit('sec'); setFormDirection('lower'); setFormCategory('speed'); setFormCategoryLabel('Speed & Acceleration'); setFormDisplayUnit(''); setFormAllowKg(false); setFormFeetInches(false); setFormRowTime(false); setFormAthleteType('athlete'); setFormShowOnBoard(false); setFormBoardSection(''); setFormBoardFormat('fixed2'); };
  const startEdit = (t) => { setEditingTest(t.id); setFormId(t.id); setFormName(t.name); setFormUnit(t.unit); setFormDirection(t.direction); setFormCategory(t.category); setFormCategoryLabel(t.category_label || ''); setFormDisplayUnit(t.display_unit || ''); setFormAllowKg(t.allow_kg || false); setFormFeetInches(t.feet_inches || false); setFormRowTime(t.row_time || false); setFormAthleteType(t.athlete_type || 'athlete'); setFormShowOnBoard(t.show_on_record_board || false); setFormBoardSection(t.record_board_section || ''); setFormBoardFormat(t.record_board_format || 'fixed2'); setShowAddForm(false); };
  const handleSave = async () => {
    if (!formName) { alert('Test name is required'); return; }
    const testData = { name: formName, unit: formUnit, direction: formDirection, category: formCategory, category_label: formCategoryLabel || categoryLabels[formCategory], display_unit: formDisplayUnit || null, allow_kg: formAllowKg, feet_inches: formFeetInches, row_time: formRowTime, athlete_type: formAthleteType, show_on_record_board: formShowOnBoard, record_board_section: formShowOnBoard ? formBoardSection : null, record_board_format: formBoardFormat };
    if (editingTest) {
      const { error } = await supabase.from('tests').update(testData).eq('id', editingTest);
      if (!error) { setTestDefs(testDefs.map(t => t.id === editingTest ? { ...t, ...testData } : t)); showNotification(formName + ' updated!'); setEditingTest(null); resetForm(); }
      else { showNotification('Error saving', 'error'); }
    } else {
      const newId = formId || formName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
      if (testDefs.find(t => t.id === newId)) { alert('A test with this ID already exists'); return; }
      const maxSort = testDefs.length > 0 ? Math.max(...testDefs.map(t => t.sort_order || 0)) : 0;
      const { data, error } = await supabase.from('tests').insert([{ id: newId, ...testData, sort_order: maxSort + 1, active: true }]).select();
      if (data) { setTestDefs([...testDefs, data[0]]); showNotification(formName + ' added!'); setShowAddForm(false); resetForm(); }
      if (error) showNotification('Error adding test: ' + error.message, 'error');
    }
  };
  const handleDelete = async (testId, testName) => { if (!window.confirm(`Delete "${testName}"? This won't delete existing results but the test won't appear in the app anymore.`)) return; const { error } = await supabase.from('tests').update({ active: false }).eq('id', testId); if (!error) { setTestDefs(testDefs.filter(t => t.id !== testId)); showNotification(testName + ' removed'); } };
  const iStyle = { padding: '10px 14px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 8, color: '#fff', fontSize: 14, width: '100%' };
  const grouped = {}; testDefs.forEach(t => { const cat = t.category_label || t.category; if (!grouped[cat]) grouped[cat] = []; grouped[cat].push(t); });
  const renderForm = () => (
    <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: 24, marginBottom: 24, border: '1px solid rgba(0,212,255,0.3)' }}>
      <h3 style={{ margin: '0 0 16px 0', color: '#00d4ff' }}>{editingTest ? `Edit: ${formName}` : 'Add New Test'}</h3>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 16 }}>
        <div><label style={{ display: 'block', marginBottom: 4, fontSize: 12, color: '#888' }}>Test Name *</label><input type="text" value={formName} onChange={(e) => setFormName(e.target.value)} placeholder="e.g. 40-Yard Dash" style={iStyle} /></div>
        <div><label style={{ display: 'block', marginBottom: 4, fontSize: 12, color: '#888' }}>Unit</label><select value={formUnit} onChange={(e) => { setFormUnit(e.target.value); if (e.target.value === 'sec') { setFormDirection('lower'); setFormBoardFormat('fixed2'); } if (e.target.value === 'lbs') { setFormDirection('higher'); setFormAllowKg(true); setFormBoardFormat('round'); } if (e.target.value === 'inches') { setFormDirection('higher'); setFormBoardFormat('fixed1'); } }} style={iStyle}><option value="sec">Seconds (time)</option><option value="lbs">Pounds (weight)</option><option value="inches">Inches (distance)</option><option value="reps">Reps</option><option value="ratio">Ratio/Score</option><option value="%">Percentage</option></select></div>
        <div><label style={{ display: 'block', marginBottom: 4, fontSize: 12, color: '#888' }}>Better is...</label><select value={formDirection} onChange={(e) => setFormDirection(e.target.value)} style={iStyle}><option value="lower">Lower (faster times)</option><option value="higher">Higher (heavier/taller)</option></select></div>
        <div><label style={{ display: 'block', marginBottom: 4, fontSize: 12, color: '#888' }}>Category</label><select value={formCategory} onChange={(e) => { setFormCategory(e.target.value); setFormCategoryLabel(categoryLabels[e.target.value]); }} style={iStyle}><option value="speed">Speed</option><option value="agility">Agility / COD</option><option value="power">Power</option><option value="strength">Strength</option><option value="conditioning">Conditioning</option><option value="body_comp">Body Composition</option></select></div>
        <div><label style={{ display: 'block', marginBottom: 4, fontSize: 12, color: '#888' }}>For</label><select value={formAthleteType} onChange={(e) => setFormAthleteType(e.target.value)} style={iStyle}><option value="athlete">Youth Athletes Only</option><option value="adult">Adult Clients Only</option><option value="both">Both</option></select></div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}><label style={{ fontSize: 12, color: '#888' }}>Options</label><label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#aaa', cursor: 'pointer' }}><input type="checkbox" checked={formAllowKg} onChange={(e) => setFormAllowKg(e.target.checked)} /> Allow kg entry</label><label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#aaa', cursor: 'pointer' }}><input type="checkbox" checked={formFeetInches} onChange={(e) => setFormFeetInches(e.target.checked)} /> Feet & inches input</label><label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#aaa', cursor: 'pointer' }}><input type="checkbox" checked={formShowOnBoard} onChange={(e) => setFormShowOnBoard(e.target.checked)} /> Show on record board</label></div>
      </div>
      <div style={{ marginTop: 20, display: 'flex', gap: 12 }}><button onClick={handleSave} style={{ padding: '12px 28px', background: 'linear-gradient(135deg, #00ff88 0%, #00cc6a 100%)', border: 'none', borderRadius: 8, color: '#0a1628', fontWeight: 700, cursor: 'pointer', fontSize: 15 }}>{editingTest ? 'Save Changes' : 'Add Test'}</button><button onClick={() => { setEditingTest(null); setShowAddForm(false); resetForm(); }} style={{ padding: '12px 28px', background: 'rgba(255,255,255,0.1)', border: 'none', borderRadius: 8, color: '#fff', cursor: 'pointer' }}>Cancel</button></div>
    </div>
  );
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24, flexWrap: 'wrap', gap: 16 }}><div><h1 style={{ fontFamily: "'Archivo Black', sans-serif", fontSize: 32, marginBottom: 8 }}>Test Settings</h1><p style={{ color: '#888' }}>{testDefs.length} active tests — add, edit, or remove tests here</p></div><button onClick={() => { setShowAddForm(true); setEditingTest(null); resetForm(); }} style={{ padding: '14px 28px', background: 'linear-gradient(135deg, #00d4ff 0%, #0099cc 100%)', border: 'none', borderRadius: 8, color: '#0a1628', fontSize: 16, fontWeight: 700, cursor: 'pointer' }}>+ Add Test</button></div>
      {(showAddForm || editingTest) && renderForm()}
      {Object.entries(grouped).map(([catLabel, tests]) => (
        <div key={catLabel} style={{ marginBottom: 28 }}>
          <div style={{ fontSize: 13, color: '#00d4ff', textTransform: 'uppercase', letterSpacing: 2, borderLeft: '3px solid #00d4ff', paddingLeft: 10, marginBottom: 12 }}>{catLabel}</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {tests.map(t => (<div key={t.id} style={{ display: 'flex', alignItems: 'center', padding: '12px 16px', background: editingTest === t.id ? 'rgba(0,212,255,0.08)' : 'rgba(255,255,255,0.03)', borderRadius: 8, border: editingTest === t.id ? '1px solid rgba(0,212,255,0.3)' : '1px solid rgba(255,255,255,0.07)', gap: 12 }}><div style={{ flex: 1 }}><span style={{ fontWeight: 600, fontSize: 15 }}>{t.name}</span><span style={{ color: '#666', fontSize: 12, marginLeft: 8 }}>{t.unit} · {t.direction === 'lower' ? '↓ lower is better' : '↑ higher is better'}</span></div><div style={{ display: 'flex', gap: 6 }}>{t.show_on_record_board && <span style={{ fontSize: 11, background: 'rgba(200,150,62,0.15)', color: '#C8963E', padding: '3px 8px', borderRadius: 4, fontWeight: 600 }}>Board</span>}{t.athlete_type === 'adult' && <span style={{ fontSize: 11, background: 'rgba(255,165,0,0.15)', color: '#FFA500', padding: '3px 8px', borderRadius: 4, fontWeight: 600 }}>Adult</span>}{t.athlete_type === 'both' && <span style={{ fontSize: 11, background: 'rgba(0,212,255,0.15)', color: '#00d4ff', padding: '3px 8px', borderRadius: 4, fontWeight: 600 }}>Both</span>}</div><button onClick={() => startEdit(t)} style={{ padding: '6px 14px', background: 'rgba(0,212,255,0.15)', border: 'none', borderRadius: 4, color: '#00d4ff', cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>Edit</button><button onClick={() => handleDelete(t.id, t.name)} style={{ padding: '6px 14px', background: 'rgba(255,100,100,0.15)', border: 'none', borderRadius: 4, color: '#ff6666', cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>Remove</button></div>))}
          </div>
        </div>
      ))}
    </div>
  );
}

/* ===================== PROGRESS REPORTS PAGE ===================== */
const TEST_DESCRIPTIONS = {
  '5_10_fly': 'their acceleration — how quickly they get up to speed',
  'max_velocity': 'how fast they can run at top-end speed',
  '5_0_5': 'agility — how quickly they can change direction',
  '5_10_5': 'change of direction speed',
  'rsi': 'reactive strength — how springy and elastic they are off the ground',
  'approach_jump': 'their running jump',
  'sl_rsi_left': 'single-leg ground contact (left)',
  'sl_rsi_right': 'single-leg ground contact (right)',
};

function ProgressReportsPage({ athletes, results, testDefs, getTestById, showNotification, onSelectAthlete }) {
  const [selectedAthlete, setSelectedAthlete] = useState(null);
  const [sentReports, setSentReports] = useState([]);
  const [copied, setCopied] = useState(false);
  const [search, setSearch] = useState('');

  useEffect(() => {
    const loadSent = async () => {
      const { data } = await supabase.from('progress_reports').select('*').order('sent_at', { ascending: false });
      if (data) setSentReports(data);
    };
    loadSent();
  }, []);

  const BLOG_URL = 'https://wilmingtonstrength.com/post/what-we-test-and-why';
  const QUARTER_DAYS = 90; // "last 3 months"
  const quarterCutoff = new Date(); quarterCutoff.setDate(quarterCutoff.getDate() - QUARTER_DAYS);
  const asDate = (d) => new Date(String(d).slice(0, 10) + 'T00:00:00');

  // When the athlete "started" = their first recorded test date.
  const firstTestDate = (athleteId) => {
    const dates = results.filter(r => r.athlete_id === athleteId).map(r => r.test_date).filter(Boolean).map(d => String(d).slice(0, 10)).sort();
    return dates.length ? asDate(dates[0]) : null;
  };
  // PRs set in the last quarter.
  const recentPRCount = (athleteId) => results.filter(r => r.athlete_id === athleteId && r.is_pr && asDate(r.test_date) >= quarterCutoff).length;

  // Every test improved SINCE THE ATHLETE STARTED: first recorded value -> best.
  const improvementsSinceStart = (athleteId) => {
    const byTest = {};
    results.filter(r => r.athlete_id === athleteId).forEach(r => {
      const v = parseFloat(r.converted_value); if (isNaN(v)) return;
      (byTest[r.test_id] = byTest[r.test_id] || []).push({ date: String(r.test_date).slice(0, 10), value: v, raw: parseFloat(r.raw_value) });
    });
    const out = [];
    Object.keys(byTest).forEach(testId => {
      const td = getTestById(testId); if (!td || String(testId).startsWith('_')) return;
      const arr = byTest[testId]; if (arr.length < 2) return;
      arr.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
      const first = arr[0];
      let best = arr[0];
      for (const x of arr) { if (td.direction === 'higher' ? x.value > best.value : x.value < best.value) best = x; }
      const improved = td.direction === 'higher' ? best.value > first.value : best.value < first.value;
      if (!improved) return;
      const pct = first.value !== 0 ? Math.round(Math.abs(best.value - first.value) / Math.abs(first.value) * 100) : 0;
      out.push({ testId, testName: td.name, direction: td.direction, unit: td.display_unit || td.unit, oldValue: first.value, newValue: best.value, oldRaw: first.raw, newRaw: best.raw, feetInches: td.feet_inches, convertFormula: td.convert_formula, startDate: first.date, bestDate: best.date, pct, description: TEST_DESCRIPTIONS[testId] || '' });
    });
    out.sort((a, b) => b.pct - a.pct);
    return out;
  };

  // Eligible = active youth, first test 3+ months ago, improved on at least one test.
  const youthAthletes = athletes.filter(a => (a.type || 'athlete') === 'athlete' && (a.status === 'Active' || a.status === 'active'));
  const flaggedAthletes = youthAthletes.map(a => {
    const first = firstTestDate(a.id);
    const improvements = improvementsSinceStart(a.id);
    const prCount = recentPRCount(a.id);
    const lastSent = sentReports.find(sr => sr.athlete_id === a.id);
    const eligible = !!first && first <= quarterCutoff && improvements.length >= 1;
    // `prs` kept as an alias so existing render code (formatVal etc.) works.
    return { athlete: a, prs: improvements, improvements, prCount, firstDate: first, eligible, lastSent };
  }).filter(a => a.eligible).sort((a, b) => (b.prCount - a.prCount) || (b.improvements.length - a.improvements.length));

  const formatVal = (pr) => {
    if (pr.feetInches) return formatFeetInches(pr.newValue);
    if (pr.unit === 'sec') return pr.newValue.toFixed(2) + 's';
    if (pr.unit === 'MPH') return pr.newValue.toFixed(1) + ' MPH';
    if (pr.unit === 'inches') return pr.newValue.toFixed(1) + '"';
    if (pr.unit === 'lbs') return Math.round(pr.newValue) + ' lbs';
    return pr.newValue.toFixed(1);
  };
  const formatOldVal = (pr) => {
    if (pr.feetInches) return formatFeetInches(pr.oldValue);
    if (pr.unit === 'sec') return pr.oldValue.toFixed(2) + 's';
    if (pr.unit === 'MPH') return pr.oldValue.toFixed(1) + ' MPH';
    if (pr.unit === 'inches') return pr.oldValue.toFixed(1) + '"';
    if (pr.unit === 'lbs') return Math.round(pr.oldValue) + ' lbs';
    return pr.oldValue.toFixed(1);
  };
  const improvementText = (pr) => {
    const diff = Math.abs(pr.newValue - pr.oldValue);
    if (pr.unit === 'sec') return diff.toFixed(2) + 's faster';
    if (pr.unit === 'MPH') return diff.toFixed(1) + ' MPH faster';
    if (pr.unit === 'inches') return diff.toFixed(1) + '" higher';
    if (pr.unit === 'lbs') return Math.round(diff) + ' lbs stronger';
    if (pr.feetInches) return formatFeetInches(diff) + ' further';
    return diff.toFixed(1) + ' better';
  };
  const pctText = (pr) => {
    if (pr.oldValue === 0) return '';
    const pct = Math.round(Math.abs(pr.newValue - pr.oldValue) / Math.abs(pr.oldValue) * 100);
    if (pct < 1) return '';
    return pct + '%';
  };

  const generateMessage = (athleteData) => {
    const a = athleteData.athlete;
    const imps = athleteData.improvements;
    const prc = athleteData.prCount;
    const name = a.first_name;
    const sinceLabel = athleteData.firstDate ? ` (${athleteData.firstDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })})` : '';
    let msg = `Hey! Quick quarterly progress update on ${name}. `;
    if (prc > 0) msg += `Over the last 3 months ${name} set ${prc} new personal record${prc !== 1 ? 's' : ''}. `;
    msg += `Here's how far ${name} has come since we started tracking${sinceLabel}:\n\n`;
    imps.forEach(pr => {
      msg += `• ${pr.testName}: ${formatOldVal(pr)} → ${formatVal(pr)}\n`;
    });
    // If none of the improvements are strength lifts, explain the strength cadence.
    const hasStrength = imps.some(pr => { const td = getTestById(pr.testId); return td && td.category === 'strength'; });
    if (!hasStrength) {
      msg += `\nDon't see strength numbers yet? We test strength about once a quarter, so an athlete usually needs ~5–6 months of consistent attendance before we have both a starting number and a retest to show progress. ${name}'s strength progress will show up as they keep coming in.\n`;
    }
    msg += `\nWant the full breakdown of what each test measures and why we train it? Here's a deep dive: ${BLOG_URL}`;
    msg += `\n\nReally proud of the work ${name} is putting in — keep it up!`;
    return msg;
  };

  const markAsSent = async (athleteData) => {
    const msg = generateMessage(athleteData);
    const { data, error } = await supabase.from('progress_reports').insert([{
      athlete_id: athleteData.athlete.id,
      pr_count: athleteData.prCount,
      pr_summary: athleteData.improvements.map(p => p.testName).join(', '),
      message_text: msg,
    }]).select();
    if (data) {
      setSentReports([data[0], ...sentReports]);
      showNotification('Marked as sent!');
    }
    if (error) showNotification('Error: ' + error.message, 'error');
  };

  const copyMessage = (athleteData) => {
    const msg = generateMessage(athleteData);
    navigator.clipboard.writeText(msg);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    showNotification('Copied to clipboard!');
  };

  if (selectedAthlete) {
    const athleteData = flaggedAthletes.find(a => a.athlete.id === selectedAthlete);
    if (!athleteData) { setSelectedAthlete(null); return null; }
    const msg = generateMessage(athleteData);
    const age = calculateAge(athleteData.athlete.birthday);
    const wasSent = sentReports.some(sr => sr.athlete_id === selectedAthlete);

    return (
      <div>
        <button onClick={() => setSelectedAthlete(null)} style={{ padding: '8px 16px', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.15)', borderRadius: 6, color: '#aaa', cursor: 'pointer', fontSize: 13, marginBottom: 20 }}>← Back to list</button>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', marginBottom: 24, flexWrap: 'wrap', gap: 16 }}>
          <div>
            <h2 onClick={onSelectAthlete ? () => onSelectAthlete(athleteData.athlete.id) : undefined} style={{ fontFamily: "'Archivo Black', sans-serif", fontSize: 28, margin: 0, ...(onSelectAthlete ? { cursor: 'pointer', color: '#00d4ff', textDecoration: 'underline', textDecorationColor: 'rgba(0,212,255,0.4)' } : {}) }} title={onSelectAthlete ? 'Open profile' : undefined}>{athleteData.athlete.first_name} {athleteData.athlete.last_name}</h2>
            <p style={{ color: '#888', margin: '4px 0' }}>{age && `${age} yrs`}{athleteData.athlete.gender && ` · ${athleteData.athlete.gender}`} · {athleteData.prCount} PR{athleteData.prCount !== 1 ? 's' : ''} in last 3 months · improved on {athleteData.improvements.length} test{athleteData.improvements.length !== 1 ? 's' : ''}{athleteData.firstDate ? ` · since ${athleteData.firstDate.toLocaleDateString('en-US', { month: 'short', year: 'numeric' })}` : ''}</p>
          </div>
          {wasSent && <span style={{ padding: '6px 14px', background: 'rgba(0,255,136,0.15)', borderRadius: 6, color: '#00ff88', fontSize: 13, fontWeight: 600 }}>Previously sent</span>}
        </div>

        <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: 24, border: '1px solid rgba(255,255,255,0.1)', marginBottom: 24 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
            <h3 style={{ margin: 0, fontSize: 16, color: '#00d4ff', textTransform: 'uppercase', letterSpacing: 2 }}>Improvement Since Day One</h3>
            <button onClick={() => {
              const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
              const rows = athleteData.improvements;
              const w = 700, rowH = 64, padTop = 150, padBot = 56, barMax = 300, barX = w - 40 - barMax;
              const h = padTop + rows.length * rowH + padBot;
              const maxPct = Math.max(1, ...rows.map(r => r.pct));
              const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
              svg.setAttribute('width', w); svg.setAttribute('height', h); svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
              let c = `<rect width="${w}" height="${h}" fill="#0a1628" rx="20"/>`;
              c += `<rect x="6" y="6" width="${w - 12}" height="${h - 12}" fill="none" stroke="rgba(0,212,255,0.18)" stroke-width="2" rx="16"/>`;
              c += `<text x="40" y="52" fill="#00d4ff" font-family="Arial Black,sans-serif" font-size="30" font-weight="900">WILMINGTON STRENGTH</text>`;
              c += `<text x="40" y="86" fill="#fff" font-family="Arial Black,sans-serif" font-size="34" font-weight="900">${esc(athleteData.athlete.first_name + ' ' + athleteData.athlete.last_name)}</text>`;
              c += `<text x="40" y="118" fill="#8a96a3" font-family="Arial,sans-serif" font-size="18">Progress since we started tracking${athleteData.prCount > 0 ? ` · ${athleteData.prCount} PR${athleteData.prCount !== 1 ? 's' : ''} this quarter` : ''}</text>`;
              rows.forEach((pr, i) => {
                const y = padTop + i * rowH;
                const bw = Math.max(6, Math.round((pr.pct / maxPct) * barMax));
                c += `<text x="40" y="${y + 20}" fill="#e8e8e8" font-family="Arial,sans-serif" font-size="18" font-weight="700">${esc(pr.testName)}</text>`;
                c += `<text x="40" y="${y + 42}" fill="#8a96a3" font-family="Arial,sans-serif" font-size="15">${esc(formatOldVal(pr))} → ${esc(formatVal(pr))}</text>`;
                c += `<rect x="${barX}" y="${y + 6}" width="${barMax}" height="26" fill="rgba(255,255,255,0.05)" rx="13"/>`;
                c += `<rect x="${barX}" y="${y + 6}" width="${bw}" height="26" fill="#00ff88" rx="13"/>`;
                c += `<text x="${barX + barMax}" y="${y + 25}" fill="#00ff88" font-family="Arial Black,sans-serif" font-size="16" font-weight="900" text-anchor="end">${esc(improvementText(pr))}</text>`;
              });
              c += `<text x="${w / 2}" y="${h - 22}" fill="#5a6a7a" font-family="Arial,sans-serif" font-size="14" text-anchor="middle">wilmingtonstrength.com · what we test &amp; why</text>`;
              svg.innerHTML = c;
              const svgData = new XMLSerializer().serializeToString(svg);
              const canvas = document.createElement('canvas'); canvas.width = w * 2; canvas.height = h * 2;
              const ctx = canvas.getContext('2d'); ctx.scale(2, 2);
              const img = new Image();
              img.onload = () => { ctx.drawImage(img, 0, 0); const link = document.createElement('a'); link.download = `${athleteData.athlete.first_name}_${athleteData.athlete.last_name}_progress.png`; link.href = canvas.toDataURL('image/png'); link.click(); };
              img.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svgData)));
            }} style={{ padding: '8px 16px', background: 'rgba(0,212,255,0.15)', border: '1px solid rgba(0,212,255,0.3)', borderRadius: 6, color: '#00d4ff', cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>Save Image</button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 12 }}>
            {athleteData.prs.map(pr => (
              <div key={pr.testId} style={{ background: 'rgba(0,255,136,0.06)', borderRadius: 10, padding: '16px 20px', border: '1px solid rgba(0,255,136,0.2)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <div style={{ fontSize: 14, fontWeight: 700, color: '#00ff88' }}>{pr.testName}</div>
                </div>
                {pr.description && <div style={{ fontSize: 12, color: '#888', marginBottom: 8 }}>{pr.description}</div>}
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <span style={{ color: '#666', fontSize: 16 }}>{formatOldVal(pr)}</span>
                  <span style={{ color: '#00ff88', fontSize: 18 }}>→</span>
                  <span style={{ color: '#00ff88', fontWeight: 800, fontSize: 20 }}>{formatVal(pr)}</span>
                </div>
                <div style={{ fontSize: 12, color: '#00ff88', marginTop: 4 }}>{improvementText(pr)}</div>
              </div>
            ))}
          </div>
        </div>

        <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: 24, border: '1px solid rgba(255,255,255,0.1)', marginBottom: 24 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
            <h3 style={{ margin: 0, fontSize: 16, color: '#00d4ff', textTransform: 'uppercase', letterSpacing: 2 }}>Message to Parent</h3>
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={() => copyMessage(athleteData)} style={{ padding: '10px 20px', background: 'linear-gradient(135deg, #00d4ff 0%, #0099cc 100%)', border: 'none', borderRadius: 8, color: '#0a1628', fontWeight: 700, cursor: 'pointer', fontSize: 14 }}>{copied ? 'Copied!' : 'Copy Text'}</button>
              <button onClick={() => markAsSent(athleteData)} style={{ padding: '10px 20px', background: 'linear-gradient(135deg, #00ff88 0%, #00cc6a 100%)', border: 'none', borderRadius: 8, color: '#0a1628', fontWeight: 700, cursor: 'pointer', fontSize: 14 }}>Mark as Sent</button>
            </div>
          </div>
          <pre style={{ background: 'rgba(0,0,0,0.3)', borderRadius: 8, padding: 20, color: '#ccc', fontSize: 14, lineHeight: 1.6, whiteSpace: 'pre-wrap', wordWrap: 'break-word', border: '1px solid rgba(255,255,255,0.1)', margin: 0 }}>{msg}</pre>
        </div>
      </div>
    );
  }

  const shownFlagged = flaggedAthletes.filter(f => !search.trim() || (f.athlete.first_name + ' ' + f.athlete.last_name).toLowerCase().includes(search.trim().toLowerCase()));

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', marginBottom: 24, flexWrap: 'wrap', gap: 16 }}>
        <div>
          <h1 style={{ fontFamily: "'Archivo Black', sans-serif", fontSize: 32, marginBottom: 8 }}>Progress Reports</h1>
          <p style={{ color: '#888' }}>{flaggedAthletes.length} athlete{flaggedAthletes.length !== 1 ? 's' : ''} ready — active 3+ months with real improvement</p>
        </div>
        <input type="text" placeholder="Search a kid's name..." value={search} onChange={(e) => setSearch(e.target.value)} style={{ padding: '12px 16px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 8, color: '#fff', fontSize: 15, width: 260 }} />
      </div>

      {/* Quarterly Tracker */}
      {(() => {
        const now = new Date();
        const q = Math.floor(now.getMonth() / 3) + 1;
        const qStart = new Date(now.getFullYear(), (q - 1) * 3, 1);
        const qLabels = { 1: 'Jan\u2013Mar', 2: 'Apr\u2013Jun', 3: 'Jul\u2013Sep', 4: 'Oct\u2013Dec' };
        const sentThisQ = sentReports.filter(sr => new Date(sr.sent_at) >= qStart);
        const sentIds = new Set(sentThisQ.map(sr => sr.athlete_id));
        const totalYouth = youthAthletes.length;
        const sentCount = sentIds.size;
        const pct = totalYouth > 0 ? Math.round(sentCount / totalYouth * 100) : 0;
        const needCount = totalYouth - sentCount;
        return (
          <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: 20, border: '1px solid rgba(255,255,255,0.08)', marginBottom: 24 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <h3 style={{ margin: 0, fontSize: 14, color: '#00d4ff', textTransform: 'uppercase', letterSpacing: 2 }}>Q{q} {now.getFullYear()} Progress Report Tracker ({qLabels[q]})</h3>
              <span style={{ fontSize: 13, color: '#888' }}>{sentCount}/{totalYouth} athletes ({pct}%)</span>
            </div>
            <div style={{ background: 'rgba(0,0,0,0.3)', borderRadius: 8, height: 12, overflow: 'hidden', marginBottom: 12 }}>
              <div style={{ width: pct + '%', height: '100%', background: 'linear-gradient(90deg, #00ff88 0%, #00d4ff 100%)', borderRadius: 8, transition: 'width 0.5s' }} />
            </div>
            <div style={{ display: 'flex', gap: 16 }}>
              <div style={{ padding: '8px 16px', background: 'rgba(0,255,136,0.1)', borderRadius: 8, flex: 1, textAlign: 'center' }}>
                <div style={{ fontSize: 24, fontWeight: 800, color: '#00ff88' }}>{sentCount}</div>
                <div style={{ fontSize: 11, color: '#888', textTransform: 'uppercase' }}>Sent</div>
              </div>
              <div style={{ padding: '8px 16px', background: 'rgba(255,165,0,0.1)', borderRadius: 8, flex: 1, textAlign: 'center' }}>
                <div style={{ fontSize: 24, fontWeight: 800, color: '#FFA500' }}>{needCount}</div>
                <div style={{ fontSize: 11, color: '#888', textTransform: 'uppercase' }}>Remaining</div>
              </div>
              <div style={{ padding: '8px 16px', background: 'rgba(0,212,255,0.1)', borderRadius: 8, flex: 1, textAlign: 'center' }}>
                <div style={{ fontSize: 24, fontWeight: 800, color: '#00d4ff' }}>{flaggedAthletes.filter(a => !sentIds.has(a.athlete.id)).length}</div>
                <div style={{ fontSize: 11, color: '#888', textTransform: 'uppercase' }}>Ready Now</div>
              </div>
            </div>
          </div>
        );
      })()}

      {flaggedAthletes.length === 0 ? (
        <div style={{ textAlign: 'center', padding: 48, color: '#666' }}><p style={{ fontSize: 18 }}>No athletes are report-ready yet.</p><p style={{ fontSize: 13 }}>An athlete shows up here once they've been testing for 3+ months and have improved on at least one test.</p></div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {search.trim() && shownFlagged.length === 0 && (
            <div style={{ textAlign: 'center', padding: 32, color: '#666' }}>No report-ready athlete matches “{search.trim()}”. If they're not listed here, there's no progress report available for them yet.</div>
          )}
          {shownFlagged.map(({ athlete, prs, prCount, lastSent }) => {
            const age = calculateAge(athlete.birthday);
            const wasSent = !!lastSent;
            const sentDate = lastSent ? new Date(lastSent.sent_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : null;
            return (
              <div key={athlete.id} onClick={() => setSelectedAthlete(athlete.id)} style={{ display: 'flex', alignItems: 'center', gap: 16, padding: '16px 20px', background: wasSent ? 'rgba(0,255,136,0.03)' : 'rgba(255,255,255,0.03)', borderRadius: 12, border: `1px solid ${wasSent ? 'rgba(0,255,136,0.15)' : 'rgba(255,255,255,0.07)'}`, cursor: 'pointer' }}>
                <div style={{ width: 54, height: 54, borderRadius: 10, background: 'rgba(0,255,136,0.15)', border: '2px solid rgba(0,255,136,0.3)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                  <span style={{ fontSize: 20, fontWeight: 900, fontFamily: "'Archivo Black', sans-serif", color: '#00ff88', lineHeight: 1 }}>{prCount}</span>
                  <span style={{ fontSize: 8, color: '#00ff88', letterSpacing: 1, marginTop: 1 }}>PR{prCount !== 1 ? 's' : ''}</span>
                </div>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 700, fontSize: 16 }}>{athlete.first_name} {athlete.last_name}</div>
                  <div style={{ fontSize: 12, color: '#666', marginTop: 2 }}>{age && `${age} yrs`}{athlete.gender && ` · ${athlete.gender}`} · {prCount} PR{prCount !== 1 ? 's' : ''} this quarter · improved on {prs.length} test{prs.length !== 1 ? 's' : ''}</div>
                </div>
                {wasSent ? (
                  <div style={{ textAlign: 'right', flexShrink: 0 }}><span style={{ fontSize: 12, color: '#00ff88', fontWeight: 600 }}>Sent {sentDate}</span></div>
                ) : (
                  <div style={{ padding: '6px 14px', background: 'rgba(255,165,0,0.15)', borderRadius: 6, color: '#FFA500', fontSize: 12, fontWeight: 600, flexShrink: 0 }}>Needs Report</div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {sentReports.length > 0 && (
        <div style={{ marginTop: 32 }}>
          <h3 style={{ color: '#666', fontSize: 14, textTransform: 'uppercase', letterSpacing: 2, marginBottom: 12 }}>Recently Sent ({sentReports.length})</h3>
          {sentReports.slice(0, 10).map(sr => {
            const a = athletes.find(x => x.id === sr.athlete_id);
            return (
              <div key={sr.id} style={{ padding: '8px 16px', borderBottom: '1px solid rgba(255,255,255,0.05)', display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#666' }}>
                <span>{a ? `${a.first_name} ${a.last_name}` : 'Unknown'} — {sr.pr_count} PRs ({sr.pr_summary})</span>
                <span>{new Date(sr.sent_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ===================== MPH CLUB PAGE ===================== */
function MphClubPage({ athletes, results }) {
  const CLUB_MPHS = [22, 21, 20, 19, 18, 17];
  const CLUB_COLORS = {
    22: { bg: 'linear-gradient(135deg, #ff0044 0%, #cc0033 100%)', text: '#fff', badge: '#ff0044' },
    21: { bg: 'linear-gradient(135deg, #ffd700 0%, #ffaa00 100%)', text: '#0a1628', badge: '#ffd700' },
    20: { bg: 'linear-gradient(135deg, #ff6b00 0%, #e55d00 100%)', text: '#0a1628', badge: '#ff6b00' },
    19: { bg: 'linear-gradient(135deg, #00ff88 0%, #00cc6a 100%)', text: '#0a1628', badge: '#00ff88' },
    18: { bg: 'linear-gradient(135deg, #00d4ff 0%, #0099cc 100%)', text: '#0a1628', badge: '#00d4ff' },
    17: { bg: 'linear-gradient(135deg, #a855f7 0%, #7c3aed 100%)', text: '#fff', badge: '#a855f7' },
  };

  const velocityResults = results.filter(r => r.test_id === 'max_velocity');
  const athleteBest = {};
  velocityResults.forEach(r => {
    const val = parseFloat(r.converted_value);
    if (isNaN(val)) return;
    const aId = r.athlete_id;
    if (!athleteBest[aId] || val > athleteBest[aId].val) {
      athleteBest[aId] = { val, date: r.test_date };
    }
  });

  const clubs = {};
  CLUB_MPHS.forEach(mph => { clubs[mph] = []; });
  Object.entries(athleteBest).forEach(([aId, { val, date }]) => {
    const numId = typeof aId === 'string' ? parseInt(aId) : aId;
    const a = athletes.find(x => x.id === numId);
    if (!a || (a.type || 'athlete') !== 'athlete') return; // youth only — exclude adult/club
    CLUB_MPHS.forEach(mph => {
      if (val >= mph) clubs[mph].push({ athlete: a, best: val, date });
    });
  });
  CLUB_MPHS.forEach(mph => {
    clubs[mph].sort((a, b) => b.best - a.best);
  });
  const totalMembers = new Set();
  CLUB_MPHS.forEach(mph => clubs[mph].forEach(m => totalMembers.add(m.athlete.id)));

  return (
    React.createElement('div', null,
      React.createElement('div', { style: { marginBottom: 32 } },
        React.createElement('h1', { style: { fontFamily: "'Archivo Black', sans-serif", fontSize: 32, marginBottom: 8 } }, 'MPH Club'),
        React.createElement('p', { style: { color: '#888', fontSize: 14 } },
          totalMembers.size + ' athlete' + (totalMembers.size !== 1 ? 's' : '') + ' across ' + CLUB_MPHS.length + ' speed clubs'
        )
      ),
      CLUB_MPHS.map(mph => {
        const members = clubs[mph];
        const colors = CLUB_COLORS[mph];
        return React.createElement('div', { key: mph, style: { marginBottom: 24, borderRadius: 12, overflow: 'hidden', border: '1px solid rgba(255,255,255,0.1)' } },
          React.createElement('div', { style: { background: colors.bg, padding: '16px 24px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
            React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 12 } },
              React.createElement('span', { style: { fontFamily: "'Archivo Black', sans-serif", fontSize: 28, color: colors.text } }, mph),
              React.createElement('span', { style: { fontSize: 16, fontWeight: 700, color: colors.text, opacity: 0.8 } }, 'MPH CLUB')
            ),
            React.createElement('span', { style: { fontSize: 14, fontWeight: 600, color: colors.text, opacity: 0.7 } },
              members.length + ' member' + (members.length !== 1 ? 's' : '')
            )
          ),
          members.length === 0
            ? React.createElement('div', { style: { background: 'rgba(0,0,0,0.3)', padding: '20px 24px', textAlign: 'center', color: '#555', fontSize: 14, fontStyle: 'italic' } }, 'No members yet')
            : React.createElement('div', { style: { background: 'rgba(0,0,0,0.3)' } },
                members.map((m, i) => {
                  const age = calculateAge(m.athlete.birthday);
                  const isAdult = (m.athlete.type === 'adult');
                  return React.createElement('div', { key: m.athlete.id, style: { padding: '12px 24px', borderBottom: i < members.length - 1 ? '1px solid rgba(255,255,255,0.05)' : 'none', display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
                    React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 12 } },
                      React.createElement('span', { style: { color: '#666', fontSize: 13, width: 28, textAlign: 'right' } }, '#' + (i + 1)),
                      React.createElement('span', { style: { fontWeight: 600, fontSize: 15, color: '#fff' } },
                        m.athlete.first_name + ' ' + m.athlete.last_name
                      ),
                      age && React.createElement('span', { style: { color: '#888', fontSize: 12 } }, age + ' yrs'),
                      isAdult && React.createElement('span', { style: { fontSize: 11, background: 'rgba(255,165,0,0.2)', color: '#FFA500', padding: '1px 6px', borderRadius: 10, fontWeight: 600 } }, 'ADULT')
                    ),
                    React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 16 } },
                      React.createElement('span', { style: { fontFamily: "'Archivo Black', sans-serif", fontSize: 16, color: colors.badge } },
                        m.best.toFixed(1) + ' MPH'
                      ),
                      React.createElement('span', { style: { color: '#666', fontSize: 12 } },
                        new Date(m.date + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                      )
                    )
                  );
                })
              )
        );
      })
    )
  );
}

/* ===================== ADULT PROGRAM PAGE =====================
   Displays the current month's warm-up + movement + Challenge of the Month
   leaderboard (top male + top female for the challenge test, filtered to
   results recorded THIS month, adult category only). Auto-swaps to the next
   month's routine on the 1st via ADULT_PROGRAM_MONTHS lookup. */
function AdultProgramPage({ athletes, results, getTestById, adultPrograms, autoTvMode, kiosk }) {
  const now = new Date();
  const currentMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

  // Archive → selectable months (newest first). The app gates on a global
  // loading state, so adultPrograms is already populated by the time this renders.
  const routines = (adultPrograms || [])
    .map(p => ({ monthKey: p.month_key, label: p.label || p.month_key, warmup: (p.program && p.program.warmup) || [], movement: (p.program && p.program.movement) || {}, challenge: (p.program && p.program.challenge) || null }))
    .sort((a, b) => a.monthKey < b.monthKey ? 1 : -1);

  // 6-MONTH REPEAT: when the current month has no saved program, reuse the one
  // from 6 months earlier (Jan = Jul, Feb = Aug, ... Jun = Dec), stepping back
  // 6 months at a time until a saved month is found. So the page rolls over on
  // the 1st by itself, forever. A saved row for a month always wins over the repeat.
  if (routines.length && !routines.find(r => r.monthKey === currentMonthKey)) {
    let y = now.getFullYear();
    let m = now.getMonth() + 1;
    let source = null;
    for (let i = 0; i < 40 && !source; i++) {
      m -= 6;
      if (m < 1) { m += 12; y -= 1; }
      const key = `${y}-${String(m).padStart(2, '0')}`;
      source = routines.find(r => r.monthKey === key) || null;
    }
    if (source) {
      routines.unshift({ ...source, monthKey: currentMonthKey, label: now.toLocaleString('en-US', { month: 'long', year: 'numeric' }) });
      routines.sort((a, b) => a.monthKey < b.monthKey ? 1 : -1);
    }
  }

  // Default to the current month (saved or repeated); otherwise the newest saved
  // program. Older months stay a tap away in the picker.
  const defaultKey = (routines.find(r => r.monthKey === currentMonthKey) || routines[0] || {}).monthKey || currentMonthKey;
  const [selectedMonthKey, setSelectedMonthKey] = useState(defaultKey);
  // Once the archive loads, if the picked month isn't present, jump to the newest.
  useEffect(() => {
    if (routines.length && !routines.find(r => r.monthKey === selectedMonthKey)) {
      setSelectedMonthKey(routines[0].monthKey);
    }
  }, [adultPrograms]); // eslint-disable-line
  const routine = routines.find(r => r.monthKey === selectedMonthKey) || null;
  const monthLabel = routine ? routine.label : now.toLocaleString('en-US', { month: 'long', year: 'numeric' });
  const isPastMonth = routine && routine.monthKey < currentMonthKey;

  // Challenge leaderboard for the SELECTED month's window.
  let topMale = null;
  let topFemale = null;
  let challengeTest = null;
  let challengeDateWindow = null;
  if (routine && routine.challenge && routine.challenge.testId) {
    challengeTest = getTestById(routine.challenge.testId);
    const [yr, mo] = routine.monthKey.split('-').map(Number);
    const firstOfMonth = `${routine.monthKey}-01`;
    const lastDay = new Date(yr, mo, 0).getDate();
    const lastOfMonth = `${routine.monthKey}-${String(lastDay).padStart(2, '0')}`;
    challengeDateWindow = { first: firstOfMonth, last: lastOfMonth };
    const adultResults = results
      .filter(r => r.test_id === routine.challenge.testId)
      .filter(r => r.test_date >= firstOfMonth && r.test_date <= lastOfMonth)
      .map(r => {
        const ath = athletes.find(a => a.id === r.athlete_id);
        if (!ath || (ath.type || 'athlete') !== 'adult') return null;
        return { ...r, athlete: ath };
      })
      .filter(Boolean);
    // Pick the best result per the test's direction: highest for higher-is-better
    // (vertical, broad jump), lowest for lower-is-better (5-0-5, assault bike time).
    const dir = challengeTest ? challengeTest.direction : 'higher';
    const byGender = (g) => adultResults
      .filter(r => (r.athlete.gender || '').toLowerCase().startsWith(g))
      .sort((a, b) => dir === 'higher' ? parseFloat(b.converted_value) - parseFloat(a.converted_value) : parseFloat(a.converted_value) - parseFloat(b.converted_value))[0] || null;
    topMale = byGender('m');
    topFemale = byGender('f');
  }

  const orange = '#FFA500';
  const cyan = '#00d4ff';
  const gold = '#ffd700';
  const pink = '#ff6ba0';

  const cardBase = { background: 'rgba(255,255,255,0.03)', borderRadius: 14, padding: 24 };
  const sectionLabel = { fontSize: 12, letterSpacing: 3, fontWeight: 800, textTransform: 'uppercase' };

  // ---- TV MODE (same pattern as the Record Board) ----
  const [tvMode, setTvMode] = useState(false);
  // Wall-display deep link: auto-enter TV mode on load, and keep the URL pointed at
  // this view so a reload/power-cycle returns straight to the adult warm-ups.
  useEffect(() => { if (autoTvMode) setTvMode(true); }, [autoTvMode]);
  useEffect(() => { if (kiosk && tvMode) { try { window.history.replaceState(null, '', '?tv=adult'); } catch {} } }, [kiosk, tvMode]);
  const wakeLockRef = useRef(null);
  useEffect(() => { if (!tvMode) { if (wakeLockRef.current) { wakeLockRef.current.release().catch(() => {}); wakeLockRef.current = null; } return; } const req = async () => { try { if ('wakeLock' in navigator) { wakeLockRef.current = await navigator.wakeLock.request('screen'); } } catch {} }; req(); const h = () => { if (document.visibilityState === 'visible') req(); }; document.addEventListener('visibilitychange', h); return () => { document.removeEventListener('visibilitychange', h); if (wakeLockRef.current) { wakeLockRef.current.release().catch(() => {}); } }; }, [tvMode]);
  const tvContentRef = useRef(null); const tvContainerRef = useRef(null); const [tvScale, setTvScale] = useState(1);
  useEffect(() => { if (!tvMode) return; const recalc = () => { const content = tvContentRef.current; const container = tvContainerRef.current; if (!content || !container) return; content.style.transform = 'none'; content.style.width = container.clientWidth + 'px'; const naturalH = content.scrollHeight; const availH = container.clientHeight; const scale = Math.min(availH / naturalH, 1); setTvScale(scale); content.style.width = (container.clientWidth / scale) + 'px'; content.style.transform = `scale(${scale})`; }; const timer = setTimeout(recalc, 50); window.addEventListener('resize', recalc); return () => { clearTimeout(timer); window.removeEventListener('resize', recalc); }; }, [tvMode]);
  useEffect(() => { if (!tvMode) return; const keepAlive = setInterval(() => { document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: Math.floor(Math.random() * 1920), clientY: Math.floor(Math.random() * 1080) })); }, 600000); return () => clearInterval(keepAlive); }, [tvMode]);

  if (!routine) {
    return (
      <div>
        <div style={{ marginBottom: 24 }}>
          <div style={{ ...sectionLabel, color: orange }}>Adult Program</div>
          <h1 style={{ margin: '4px 0 0 0', fontFamily: "'Archivo Black', sans-serif", fontSize: 40 }}>{monthLabel}</h1>
        </div>
        <div style={{ ...cardBase, textAlign: 'center', padding: 48, border: `1px dashed rgba(255,165,0,0.3)` }}>
          <div style={{ fontSize: 15, color: '#aaa', marginBottom: 6 }}>No program saved for {monthLabel} yet.</div>
          <div style={{ fontSize: 12, color: '#666' }}>{routines.length > 0 ? 'Use the month picker to view a saved month.' : 'Ask Claude to add this month’s program.'}</div>
        </div>
      </div>
    );
  }

  const renderBody = (isTv) => {
    // TV mode gets much larger warm-up / movement print (readable across the
    // gym) and a more compact challenge card so it doesn't hog vertical space.
    const wuName = isTv ? 30 : 16, wuDetail = isTv ? 19 : 12, wuBadge = isTv ? 50 : 34, wuBadgeFont = isTv ? 24 : 15, wuGap = isTv ? 20 : 14;
    const mvName = isTv ? 27 : 15, mvDetail = isTv ? 18 : 12, mvBlockLabel = isTv ? 17 : 11, mvPad = isTv ? '14px 18px' : '10px 12px';
    const cardPad = isTv ? 28 : 24, labelFont = isTv ? 18 : 12;
    const chPad = isTv ? '16px 24px' : 28, chTitle = isTv ? 30 : 34, chName = isTv ? 24 : 22, chNum = isTv ? 40 : 36, chCardPad = isTv ? '14px 18px' : 22;
    return (
    <>
      {/* WARM-UP + MOVEMENT — side by side on wide screens, stacked on phone */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: isTv ? 24 : 20, marginBottom: isTv ? 16 : 24 }}>
        {/* Warm-Up */}
        <div style={{ ...cardBase, padding: cardPad, background: 'rgba(255,165,0,0.06)', border: `1px solid rgba(255,165,0,0.28)` }}>
          <div style={{ ...sectionLabel, fontSize: labelFont, color: orange, marginBottom: isTv ? 22 : 20 }}>Warm-Up</div>
          <div style={{ display: 'grid', gap: wuGap }}>
            {routine.warmup.map((e, i) => (
              <div key={i} style={{ display: 'flex', gap: isTv ? 18 : 14, alignItems: 'flex-start' }}>
                <div style={{ width: wuBadge, height: wuBadge, borderRadius: '50%', background: 'rgba(255,165,0,0.18)', color: orange, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: "'Archivo Black', sans-serif", fontSize: wuBadgeFont, flexShrink: 0 }}>{i + 1}</div>
                <div style={{ paddingTop: isTv ? 8 : 4 }}>
                  <div style={{ fontWeight: 700, fontSize: wuName, color: '#fff', lineHeight: 1.2 }}>{e.name}</div>
                  {e.detail && <div style={{ fontSize: wuDetail, color: '#bbb', marginTop: 3 }}>{e.detail}</div>}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Movement — supports two shapes: A/B day-splits (`days`) or supersets (`blocks`) */}
        <div style={{ ...cardBase, padding: cardPad, background: 'rgba(0,212,255,0.05)', border: `1px solid rgba(0,212,255,0.25)` }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: isTv ? 18 : 16, flexWrap: 'wrap', gap: 8 }}>
            <div style={{ ...sectionLabel, fontSize: labelFont, color: cyan }}>{Array.isArray(routine.movement.days) ? 'Athletic Menu' : 'Movement'}</div>
            {routine.movement.rounds && (
              <div style={{ fontSize: isTv ? 16 : 12, color: '#bbb', fontWeight: 700, letterSpacing: 1, textTransform: 'uppercase' }}>{routine.movement.rounds}</div>
            )}
          </div>
          {routine.movement.note && (
            <div style={{ fontSize: isTv ? 15 : 12, color: '#9fb3c8', lineHeight: 1.5, marginBottom: isTv ? 18 : 16, padding: isTv ? '12px 14px' : '10px 12px', background: 'rgba(0,0,0,0.18)', borderRadius: 8, borderLeft: `3px solid ${cyan}` }}>{routine.movement.note}</div>
          )}
          <div style={{ display: 'grid', gap: isTv ? 18 : 18 }}>
            {Array.isArray(routine.movement.days) ? (
              routine.movement.days.map((day) => (
                <div key={day.label}>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 10, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: isTv ? 20 : 15, color: cyan, fontWeight: 900, fontFamily: "'Archivo Black', sans-serif", letterSpacing: 1 }}>{day.label}</span>
                    {day.schedule && <span style={{ fontSize: isTv ? 14 : 11, color: '#8a96a3', letterSpacing: 1 }}>{day.schedule}</span>}
                    {day.rounds && <span style={{ fontSize: isTv ? 14 : 11, color: '#bbb', fontWeight: 700, textTransform: 'uppercase', marginLeft: 'auto' }}>{day.rounds}</span>}
                  </div>
                  <div style={{ display: 'grid', gap: 10 }}>
                    {day.exercises.map((e, i) => (
                      <div key={i} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: mvPad, background: 'rgba(0,0,0,0.2)', borderRadius: 8 }}>
                        <div style={{ fontSize: isTv ? 18 : 12, color: cyan, fontWeight: 800, fontFamily: "'Archivo Black', sans-serif", minWidth: isTv ? 34 : 22, textAlign: 'center', paddingTop: 2 }}>{i + 1}</div>
                        <div>
                          <div style={{ fontWeight: 700, fontSize: mvName }}>{e.name}</div>
                          {e.detail && <div style={{ fontSize: mvDetail, color: '#bbb', marginTop: 3 }}>{e.detail}</div>}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))
            ) : (
              (routine.movement.blocks || []).map((block) => (
                <div key={block.label}>
                  <div style={{ fontSize: mvBlockLabel, color: cyan, fontWeight: 800, letterSpacing: 2, marginBottom: 10, textTransform: 'uppercase' }}>Block {block.label}</div>
                  <div style={{ display: 'grid', gap: 10 }}>
                    {block.exercises.map((e, i) => (
                      <div key={i} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: mvPad, background: 'rgba(0,0,0,0.2)', borderRadius: 8 }}>
                        <div style={{ fontSize: isTv ? 18 : 12, color: cyan, fontWeight: 800, fontFamily: "'Archivo Black', sans-serif", minWidth: isTv ? 40 : 28, textAlign: 'center', paddingTop: 2 }}>{block.label}{block.exercises.length > 1 ? i + 1 : ''}</div>
                        <div>
                          <div style={{ fontWeight: 700, fontSize: mvName }}>{e.name}</div>
                          {e.detail && <div style={{ fontSize: mvDetail, color: '#bbb', marginTop: 3 }}>{e.detail}</div>}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* CHALLENGE OF THE MONTH */}
      {challengeTest && (
        <div style={{ background: 'linear-gradient(135deg, rgba(255,215,0,0.09), rgba(255,165,0,0.04))', borderRadius: 14, padding: chPad, border: `1px solid rgba(255,215,0,0.4)`, boxShadow: '0 0 40px rgba(255,215,0,0.05)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 12, marginBottom: isTv ? 12 : 22 }}>
            <div>
              <div style={{ ...sectionLabel, color: gold, fontSize: isTv ? 13 : 12 }}>🏆 Challenge of the Month</div>
              <h2 style={{ margin: '6px 0 0 0', fontFamily: "'Archivo Black', sans-serif", fontSize: chTitle, letterSpacing: 1 }}>{challengeTest.name}</h2>
              {routine.challenge.note && <div style={{ fontSize: isTv ? 14 : 12, color: '#c8b06a', marginTop: 4 }}>{routine.challenge.note}</div>}
            </div>
            {!isTv && (
              <div style={{ fontSize: 11, color: '#888', textAlign: 'right' }}>
                Adult category · Top male + top female<br />
                Results from {new Date(challengeDateWindow.first + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – {new Date(challengeDateWindow.last + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
              </div>
            )}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
            {[
              { label: "Men's Leader", entry: topMale, color: cyan },
              { label: "Women's Leader", entry: topFemale, color: pink },
            ].map(({ label, entry, color }) => (
              <div key={label} style={{ background: 'rgba(0,0,0,0.28)', borderRadius: 12, padding: chCardPad, border: `1px solid ${color}44`, display: 'flex', alignItems: 'center', gap: 20, flexWrap: 'wrap' }}>
                <div style={{ flex: 1, minWidth: 140 }}>
                  <div style={{ ...sectionLabel, color, fontSize: isTv ? 11 : 10 }}>{label}</div>
                  {entry ? (
                    <div style={{ fontFamily: "'Archivo Black', sans-serif", fontSize: chName, marginTop: 6, lineHeight: 1.1 }}>
                      {entry.athlete.first_name} {entry.athlete.last_name}
                    </div>
                  ) : (
                    <div style={{ marginTop: 8, color: '#666', fontSize: isTv ? 16 : 14, fontStyle: 'italic' }}>
                      No entries yet — crown's up for grabs
                    </div>
                  )}
                  {entry && !isTv && (
                    <div style={{ fontSize: 12, color: '#888', marginTop: 6 }}>
                      Set {new Date(entry.test_date + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                    </div>
                  )}
                </div>
                {entry && (
                  <div style={{ fontFamily: "'Archivo Black', sans-serif", fontSize: chNum, fontWeight: 900, color, lineHeight: 1, whiteSpace: 'nowrap' }}>
                    {formatResultWithUnit(challengeTest, entry.converted_value)}
                  </div>
                )}
              </div>
            ))}
          </div>
          {!isTv && (
            <div style={{ fontSize: 11, color: '#666', marginTop: 18, textAlign: 'center' }}>
              New month, new challenge — leaderboard resets on the 1st.
            </div>
          )}
        </div>
      )}
    </>
    );
  };

  // ---- TV MODE: full-screen, auto-scaled to fit ----
  if (tvMode) {
    return (
      <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: '#0a1628', zIndex: 9999, padding: '10px 12px', overflow: 'hidden', height: '100vh', display: 'flex', flexDirection: 'column' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, paddingBottom: 8, borderBottom: `4px solid ${orange}` }}>
          <div style={{ fontSize: 20, fontWeight: 700, color: cyan, letterSpacing: 3, fontFamily: "'Archivo Black', sans-serif" }}>WILMINGTON STRENGTH</div>
          <div style={{ fontSize: 32, fontWeight: 700, letterSpacing: 4, color: orange, fontFamily: "'Archivo Black', sans-serif" }}>{routine.label.toUpperCase()}</div>
          <button onClick={() => setTvMode(false)} style={{ padding: '8px 16px', background: 'rgba(255,255,255,0.1)', border: '1px solid #666', borderRadius: 6, color: '#888', cursor: 'pointer', fontSize: 12 }}>EXIT TV</button>
        </div>
        <div ref={tvContainerRef} style={{ flex: 1, overflow: 'hidden', position: 'relative' }}>
          <div ref={tvContentRef} style={{ transformOrigin: 'top left', transform: `scale(${tvScale})` }}>
            {renderBody(true)}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      {/* HEADER */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12, marginBottom: 28 }}>
        <div>
          <div style={{ ...sectionLabel, color: orange }}>Adult Program{isPastMonth ? ' · Archived' : ''}</div>
          <h1 style={{ margin: '4px 0 0 0', fontFamily: "'Archivo Black', sans-serif", fontSize: 40, letterSpacing: 1 }}>{routine.label}</h1>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          {routines.length > 1 && (
            <select value={selectedMonthKey} onChange={(e) => setSelectedMonthKey(e.target.value)} style={{ padding: '10px 14px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,165,0,0.4)', borderRadius: 6, color: '#fff', fontSize: 14, fontWeight: 600 }}>
              {routines.map(r => <option key={r.monthKey} value={r.monthKey}>{r.label}{r.monthKey === currentMonthKey ? ' (current)' : ''}</option>)}
            </select>
          )}
          <button onClick={() => setTvMode(true)} style={{ padding: '10px 20px', background: 'linear-gradient(135deg, #FFA500 0%, #cc8400 100%)', border: 'none', borderRadius: 6, color: '#0a1628', cursor: 'pointer', fontWeight: 700, fontSize: 14, letterSpacing: 1 }}>TV Mode</button>
        </div>
      </div>
      {renderBody(false)}
    </div>
  );
}
