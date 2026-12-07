/* Heart Health Log: a local-only blood pressure & cholesterol tracker.
   All data lives in this browser's localStorage; nothing is sent anywhere. */
(function () {
  'use strict';

  // ---------- Constants ----------
  const STORAGE_KEY = 'heartHealthLog.v1';
  const DAY_MS = 86400000;
  const CHOL_FACTOR = 38.67; // mg/dL per mmol/L for total, LDL, HDL
  const TG_FACTOR = 88.57;   // mg/dL per mmol/L for triglycerides

  const LIPIDS = [
    { key: 'total', label: 'Total', name: 'Total cholesterol', factor: CHOL_FACTOR, min: 50, max: 1000, color: 'var(--series-1)', placeholder: [180, 4.7] },
    { key: 'ldl', label: 'LDL', name: 'LDL', factor: CHOL_FACTOR, min: 10, max: 600, color: 'var(--series-2)', placeholder: [100, 2.6] },
    { key: 'hdl', label: 'HDL', name: 'HDL', factor: CHOL_FACTOR, min: 5, max: 200, color: 'var(--series-3)', placeholder: [55, 1.4] },
    { key: 'trig', label: 'Triglycerides', name: 'Triglycerides', factor: TG_FACTOR, min: 10, max: 5000, color: 'var(--series-4)', placeholder: [130, 1.5] },
  ];
  const LIPID = Object.fromEntries(LIPIDS.map((l) => [l.key, l]));

  // Blood pressure levels, as colored on the daily chart (status colors, always shown with a label)
  const LEVELS = [
    { level: 'good', label: 'Normal' },
    { level: 'warning', label: 'Elevated or low' },
    { level: 'serious', label: 'High, stage 1' },
    { level: 'critical', label: 'High, stage 2' },
  ];
  const LEVEL_COLOR = { good: 'var(--good)', warning: 'var(--warning)', serious: 'var(--serious)', critical: 'var(--critical)' };

  const RANGE_DAYS = { '1': 1, '3': 3, '7': 7, '30': 30, '90': 90, '365': 365, all: null };
  const RANGE_TEXT = { '1': 'today', '3': 'last 3 days', '7': 'last 7 days', '30': 'last 30 days', '90': 'last 90 days', '365': 'last year', all: 'all time' };
  const PREV_TEXT = { '1': 'yesterday', '3': 'previous 3 days', '7': 'previous 7 days', '30': 'previous 30 days', '90': 'previous 90 days', '365': 'previous year' };

  /* "in the last 7 days", or just "today" */
  const inRangeTxt = (t) => (t === 'today' ? 'today' : `in the ${t}`);

  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  // ---------- Formatters ----------
  const fmtDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  const fmtDateShort = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
  const fmtWeekdayDate = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  const fmtTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
  const fmtMonth = new Intl.DateTimeFormat(undefined, { month: 'short' });
  const fmtMonthYear = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' });
  const fmtHour = new Intl.DateTimeFormat(undefined, { hour: 'numeric' });
  const fmtWeekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' });

  // ---------- State ----------
  const prefersReducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const state = {
    entries: [],
    settings: { unit: 'mgdl', theme: 'auto', range: '30', effects: !prefersReducedMotion, cholOpen: false, reviewedMonth: null },
    editingId: null,
    flashId: null,
  };
  const motionOn = () => state.settings.effects;

  const MILESTONES = [3, 7, 14, 21, 30, 50, 60, 90, 100, 150, 200, 250, 300, 365, 500, 730, 1000];

  // ---------- Small helpers ----------
  const $ = (sel) => document.querySelector(sel);
  const pad2 = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const hm = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const todayYmd = () => ymd(new Date());

  function parseYmd(s) {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
  }
  function toNum(v) {
    if (v === '' || v === null || v === undefined) return null;
    const n = Number(String(v).trim());
    return Number.isFinite(n) ? n : null;
  }
  function round(n, dp) {
    const f = Math.pow(10, dp);
    return Math.round(n * f) / f;
  }
  function normTime(t) {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(t || '').trim());
    if (!m) return '';
    const h = Number(m[1]), mi = Number(m[2]);
    if (h > 23 || mi > 59) return '';
    return `${pad2(h)}:${m[2]}`;
  }
  function normDate(s) {
    const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(String(s || '').trim());
    if (!m) return '';
    const out = `${m[1]}-${pad2(m[2])}-${pad2(m[3])}`;
    const d = parseYmd(out);
    return ymd(d) === out ? out : '';
  }
  const hasBP = (e) => e.sys != null && e.dia != null;
  const hasLipids = (e) => LIPIDS.some((l) => e[l.key] != null);

  function entryTime(e) {
    const d = parseYmd(e.date);
    if (e.time) {
      const [h, mi] = e.time.split(':').map(Number);
      d.setHours(h, mi, 0, 0);
    } else {
      d.setHours(12, 0, 0, 0);
    }
    return d.getTime();
  }
  function byTimeAsc(a, b) { return entryTime(a) - entryTime(b); }
  function byTimeDesc(a, b) { return entryTime(b) - entryTime(a); }

  function formatWhen(e, withYear) {
    const d = parseYmd(e.date);
    const datePart = withYear ? fmtDate.format(d) : fmtDateShort.format(d);
    if (!e.time) return datePart;
    const [h, mi] = e.time.split(':').map(Number);
    d.setHours(h, mi);
    return `${datePart}, ${fmtTime.format(d)}`;
  }

  // ---------- Units ----------
  const isMmol = () => state.settings.unit === 'mmol';
  const unitLabel = () => (isMmol() ? 'mmol/L' : 'mg/dL');
  function toDisplay(key, mgdl) {
    if (mgdl == null) return null;
    return isMmol() ? mgdl / LIPID[key].factor : mgdl;
  }
  function fromDisplay(key, v) {
    return isMmol() ? v * LIPID[key].factor : v;
  }
  function fmtDisplayValue(v) {
    if (v == null) return '—';
    return isMmol() ? v.toFixed(2) : String(Math.round(v));
  }
  function fmtLipid(key, mgdl) {
    return fmtDisplayValue(toDisplay(key, mgdl));
  }
  /* A value suitable for putting back into an input in the current unit. */
  function inputLipid(key, mgdl) {
    if (mgdl == null) return '';
    return isMmol() ? String(round(mgdl / LIPID[key].factor, 2)) : String(round(mgdl, 1));
  }

  // ---------- Classification (general adult ranges, AHA/ACC & NCEP) ----------
  function classifyBP(sys, dia) {
    if (sys == null || dia == null) return null;
    if (sys > 180 || dia > 120) return { level: 'critical', label: 'Hypertensive crisis', crisis: true };
    if (sys >= 140 || dia >= 90) return { level: 'critical', label: 'High, stage 2' };
    if (sys >= 130 || dia >= 80) return { level: 'serious', label: 'High, stage 1' };
    if (sys < 90 || dia < 60) return { level: 'warning', label: 'Low' };
    if (sys >= 120) return { level: 'warning', label: 'Elevated' };
    return { level: 'good', label: 'Normal' };
  }

  function classifyLipid(key, mgdl) {
    if (mgdl == null) return null;
    const v = round(mgdl, 1);
    switch (key) {
      case 'total':
        if (v < 200) return { level: 'good', label: 'Desirable' };
        if (v < 240) return { level: 'warning', label: 'Borderline high' };
        return { level: 'critical', label: 'High' };
      case 'ldl':
        if (v < 100) return { level: 'good', label: 'Optimal' };
        if (v < 130) return { level: 'good', label: 'Near optimal' };
        if (v < 160) return { level: 'warning', label: 'Borderline high' };
        if (v < 190) return { level: 'serious', label: 'High' };
        return { level: 'critical', label: 'Very high' };
      case 'hdl':
        if (v < 40) return { level: 'serious', label: 'Low' };
        if (v < 60) return { level: 'good', label: 'Acceptable' };
        return { level: 'good', label: 'Protective' };
      case 'trig':
        if (v < 150) return { level: 'good', label: 'Normal' };
        if (v < 200) return { level: 'warning', label: 'Borderline high' };
        if (v < 500) return { level: 'serious', label: 'High' };
        return { level: 'critical', label: 'Very high' };
      default:
        return null;
    }
  }

  // ---------- SVG helpers & status icons ----------
  const SVGNS = 'http://www.w3.org/2000/svg';
  function svgEl(tag, attrs, parent) {
    const el = document.createElementNS(SVGNS, tag);
    if (attrs) for (const k in attrs) el.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(el);
    return el;
  }

  function statusIcon(level, size) {
    const s = size || 14;
    const svg = svgEl('svg', { viewBox: '0 0 16 16', width: s, height: s, class: 'status-icon', 'aria-hidden': 'true', focusable: 'false' });
    const mark = (ink) => {
      svgEl('path', { d: 'M8 4.4v4.3', stroke: ink, 'stroke-width': '1.9', 'stroke-linecap': 'round', fill: 'none' }, svg);
      svgEl('circle', { cx: '8', cy: '11.5', r: '1.05', fill: ink }, svg);
    };
    if (level === 'good') {
      svgEl('circle', { cx: '8', cy: '8', r: '7.5', fill: 'var(--good)' }, svg);
      svgEl('path', { d: 'M4.6 8.3l2.2 2.2 4.6-4.8', stroke: '#fff', 'stroke-width': '1.9', fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, svg);
    } else if (level === 'warning') {
      svgEl('circle', { cx: '8', cy: '8', r: '7.5', fill: 'var(--warning)' }, svg);
      mark('#0b0b0b');
    } else if (level === 'serious') {
      svgEl('path', { d: 'M8 .8l7.4 13.4H.6z', fill: 'var(--serious)', 'stroke-linejoin': 'round' }, svg);
      svgEl('path', { d: 'M8 5.6v3.9', stroke: '#fff', 'stroke-width': '1.8', 'stroke-linecap': 'round', fill: 'none' }, svg);
      svgEl('circle', { cx: '8', cy: '12', r: '1', fill: '#fff' }, svg);
    } else {
      svgEl('path', { d: 'M5.1.6h5.8l4.5 4.5v5.8l-4.5 4.5H5.1L.6 10.9V5.1z', fill: 'var(--critical)' }, svg);
      mark('#fff');
    }
    return svg;
  }

  function statusPill(cls) {
    const span = document.createElement('span');
    span.className = `status status--${cls.level}${cls.crisis ? ' status--crisis' : ''}`;
    span.appendChild(statusIcon(cls.level));
    span.appendChild(document.createTextNode(cls.label));
    return span;
  }

  // ---------- Persistence ----------
  function isYes(v) {
    return v === true || v === 1 || /^(1|true|yes|y|x)$/i.test(String(v == null ? '' : v).trim());
  }
  function sanitizeEntry(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const date = normDate(raw.date);
    if (!date) return null;
    const rawId = raw.id ? String(raw.id) : '';
    const e = {
      // ids double as storage document names, so keep them to safe characters
      id: /^[A-Za-z0-9_\-~:@+]{1,40}$/.test(rawId) ? rawId : uid(),
      date,
      time: normTime(raw.time),
      sys: toNum(raw.sys),
      dia: toNum(raw.dia),
      pulse: toNum(raw.pulse),
      total: toNum(raw.total),
      ldl: toNum(raw.ldl),
      hdl: toNum(raw.hdl),
      trig: toNum(raw.trig),
      note: raw.note ? String(raw.note).slice(0, 500) : '',
      // symbols shown on the monitor's screen
      irregular: isYes(raw.irregular),
      moved: isYes(raw.moved),
    };
    if (e.sys == null || e.dia == null) { e.sys = null; e.dia = null; e.irregular = false; e.moved = false; }
    for (const k of ['sys', 'dia', 'pulse', 'total', 'ldl', 'hdl', 'trig']) {
      if (e[k] != null && e[k] <= 0) e[k] = null;
    }
    if (!hasBP(e) && !hasLipids(e) && e.pulse == null) return null;
    return e;
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const data = JSON.parse(raw);
      if (Array.isArray(data.entries)) state.entries = data.entries.map(sanitizeEntry).filter(Boolean);
      if (data.settings) {
        if (data.settings.unit === 'mmol' || data.settings.unit === 'mgdl') state.settings.unit = data.settings.unit;
        if (['auto', 'light', 'dark'].includes(data.settings.theme)) state.settings.theme = data.settings.theme;
        if (data.settings.range in RANGE_DAYS) state.settings.range = data.settings.range;
        if (typeof data.settings.effects === 'boolean') state.settings.effects = data.settings.effects;
        if (typeof data.settings.cholOpen === 'boolean') state.settings.cholOpen = data.settings.cholOpen;
        if (typeof data.settings.reviewedMonth === 'string' && /^\d{4}-\d{2}$/.test(data.settings.reviewedMonth)) state.settings.reviewedMonth = data.settings.reviewedMonth;
      }
    } catch (err) {
      console.error(err);
      toast('Could not read saved data.', true);
    }
  }

  function persist() {
    try {
      const payload = { version: 1, settings: state.settings, entries: state.entries };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      return true;
    } catch (err) {
      console.error(err);
      toast('Could not save. Browser storage may be full or blocked.', true);
      return false;
    }
  }

  // ---------- Toast ----------
  let toastTimer = null;
  function toast(msg, isError) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.toggle('error', !!isError);
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), isError ? 5000 : 2800);
  }

  // ---------- Particle effects (canvas overlay, created on first use) ----------
  const fx = (() => {
    let canvas = null, ctx = null, parts = [], raf = 0, last = 0;

    function ensure() {
      if (canvas) return;
      canvas = document.createElement('canvas');
      canvas.className = 'fx-canvas';
      canvas.setAttribute('aria-hidden', 'true');
      document.body.appendChild(canvas);
      ctx = canvas.getContext('2d');
      fit();
      window.addEventListener('resize', fit);
    }
    function fit() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(innerWidth * dpr);
      canvas.height = Math.round(innerHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    function colors() {
      const cs = getComputedStyle(document.documentElement);
      return ['--critical', '--series-1', '--series-3', '--series-4', '--series-2', '--good']
        .map((v) => cs.getPropertyValue(v).trim()).filter(Boolean);
    }
    function heartPath(s) {
      ctx.beginPath();
      ctx.moveTo(0, s * 0.45);
      ctx.bezierCurveTo(-s * 0.6, s * 0.05, -s * 0.55, -s * 0.5, -s * 0.25, -s * 0.48);
      ctx.bezierCurveTo(-s * 0.1, -s * 0.47, 0, -s * 0.35, 0, -s * 0.22);
      ctx.bezierCurveTo(0, -s * 0.35, s * 0.1, -s * 0.47, s * 0.25, -s * 0.48);
      ctx.bezierCurveTo(s * 0.55, -s * 0.5, s * 0.6, s * 0.05, 0, s * 0.45);
      ctx.closePath();
      ctx.fill();
    }
    function sparkle(s) {
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const r = i % 2 === 0 ? s * 0.5 : s * 0.14;
        const a = (i / 8) * Math.PI * 2;
        ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      ctx.closePath();
      ctx.fill();
    }
    function run() {
      if (raf) return;
      last = performance.now();
      raf = requestAnimationFrame(tick);
    }
    function tick(now) {
      const dt = Math.min(3, (now - last) / 16.667);
      last = now;
      ctx.clearRect(0, 0, innerWidth, innerHeight);
      parts = parts.filter((p) => p.life < p.max && p.y < innerHeight + 60);
      for (const p of parts) {
        p.life += dt;
        p.vx *= Math.pow(p.drag, dt);
        p.vy = p.vy * Math.pow(p.drag, dt) + p.g * dt;
        p.x += p.vx * dt + (p.sway ? Math.sin(p.life * 0.08 + p.phase) * p.sway : 0);
        p.y += p.vy * dt;
        p.rot += p.vr * dt;
        const fadeIn = Math.min(1, p.life / 4);
        const fadeOut = Math.min(1, (p.max - p.life) / 24);
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(fadeIn, fadeOut));
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        if (p.kind === 'heart') heartPath(p.size);
        else if (p.kind === 'sparkle') sparkle(p.size);
        else if (p.kind === 'rect') {
          ctx.scale(1, Math.cos(p.life * 0.14 + p.phase));
          ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
        } else {
          ctx.beginPath();
          ctx.arc(0, 0, p.size / 2, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
      if (parts.length) raf = requestAnimationFrame(tick);
      else { raf = 0; ctx.clearRect(0, 0, innerWidth, innerHeight); }
    }

    /* A fountain of hearts and sparkles from a point (e.g. the Save button). */
    function burst(x, y, n) {
      if (!motionOn()) return;
      ensure();
      const cols = colors();
      for (let i = 0; i < n; i++) {
        const kind = i % 3 === 0 ? 'heart' : i % 3 === 1 ? 'sparkle' : 'dot';
        if (kind === 'heart') {
          // hearts drift upward like balloons and sway
          parts.push({
            kind, x: x + (Math.random() - 0.5) * 30, y,
            vx: (Math.random() - 0.5) * 2.4, vy: -2.5 - Math.random() * 2.5,
            g: -0.025, drag: 0.985, life: 0, max: 90 + Math.random() * 50,
            size: 11 + Math.random() * 9, rot: (Math.random() - 0.5) * 0.5, vr: (Math.random() - 0.5) * 0.02,
            sway: 0.5 + Math.random() * 0.6, phase: Math.random() * 6.28, color: cols[0],
          });
        } else {
          // sparks fountain out and fall
          const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.1;
          const speed = 5 + Math.random() * 7;
          parts.push({
            kind, x, y,
            vx: Math.cos(a) * speed, vy: Math.sin(a) * speed,
            g: 0.2, drag: 0.972, life: 0, max: 55 + Math.random() * 35,
            size: kind === 'sparkle' ? 8 + Math.random() * 6 : 4 + Math.random() * 3,
            rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.3,
            color: cols[1 + Math.floor(Math.random() * (cols.length - 1))],
          });
        }
      }
      run();
    }

    /* Confetti shower across the screen for streak milestones. */
    function confetti() {
      if (!motionOn()) return;
      ensure();
      const cols = colors();
      for (let i = 0; i < 160; i++) {
        parts.push({
          kind: i % 6 === 0 ? 'heart' : 'rect',
          x: Math.random() * innerWidth, y: -20 - Math.random() * innerHeight * 0.6,
          vx: (Math.random() - 0.5) * 2.5, vy: 2 + Math.random() * 3,
          g: 0.04, drag: 0.995, life: 0, max: 240 + Math.random() * 90,
          size: 7 + Math.random() * 6, rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.2,
          sway: 0.6 + Math.random() * 0.8, phase: Math.random() * 6.28,
          color: cols[i % cols.length],
        });
      }
      run();
    }

    return { burst, confetti };
  })();

  // ---------- Ripple on buttons ----------
  function ripple(ev) {
    if (!motionOn()) return;
    const b = ev.target.closest('.btn, .btn-icon, .segmented button');
    if (!b || b.classList.contains('btn-link')) return;
    const r = b.getBoundingClientRect();
    const size = Math.max(r.width, r.height) * 2.2;
    const s = document.createElement('span');
    s.className = 'ripple';
    s.style.width = s.style.height = `${size}px`;
    s.style.left = `${ev.clientX - r.left - size / 2}px`;
    s.style.top = `${ev.clientY - r.top - size / 2}px`;
    b.appendChild(s);
    const remove = () => s.remove();
    s.addEventListener('animationend', remove, { once: true });
    setTimeout(remove, 900);
  }

  // ---------- Range ----------
  function rangeStartYmd() {
    const n = RANGE_DAYS[state.settings.range];
    if (!n) return null;
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - (n - 1));
    return ymd(d);
  }
  function prevRange() {
    const n = RANGE_DAYS[state.settings.range];
    if (!n) return null;
    const end = new Date();
    end.setHours(0, 0, 0, 0);
    end.setDate(end.getDate() - n);
    const start = new Date(end);
    start.setDate(start.getDate() - (n - 1));
    return { start: ymd(start), end: ymd(end) };
  }
  function entriesInRange() {
    const start = rangeStartYmd();
    return state.entries.filter((e) => !start || e.date >= start);
  }

  // ---------- Charts ----------
  const charts = new Map(); // host element -> { cfg, width }

  function niceStep(span, count) {
    const raw = span / Math.max(1, count);
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const norm = raw / mag;
    const step = norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10;
    return step * mag;
  }
  function yScale(min, max, count) {
    const step = niceStep(max - min, count);
    const lo = Math.floor(min / step) * step;
    const hi = Math.ceil(max / step) * step;
    const ticks = [];
    for (let v = lo; v <= hi + step / 2; v += step) ticks.push(round(v, 6));
    return { lo, hi, step, ticks };
  }
  function fmtTick(v, step) {
    const dp = step < 1 ? Math.ceil(-Math.log10(step) - 1e-9) : 0;
    return v >= 1000 ? Math.round(v).toLocaleString() : v.toFixed(dp);
  }

  function xTicks(t0, t1, maxTicks) {
    const ticks = [];
    const spanDays = (t1 - t0) / DAY_MS;
    if (spanDays <= 2.5) {
      const spanH = (t1 - t0) / 3600000;
      const step = [1, 2, 3, 6, 12, 24].find((h) => spanH / h <= maxTicks) || 24;
      const d = new Date(t0);
      d.setMinutes(0, 0, 0);
      while (d.getTime() < t0 || d.getHours() % step !== 0) d.setHours(d.getHours() + 1);
      while (d.getTime() <= t1) {
        ticks.push({ t: d.getTime(), label: d.getHours() === 0 ? fmtDateShort.format(d) : fmtHour.format(d) });
        d.setHours(d.getHours() + step);
      }
      return ticks;
    }
    const dayStep = [1, 2, 3, 7, 14].find((s) => spanDays / s <= maxTicks);
    if (dayStep) {
      const d = new Date(t0);
      d.setHours(0, 0, 0, 0);
      if (d.getTime() < t0) d.setDate(d.getDate() + 1);
      while (d.getTime() <= t1) {
        ticks.push({ t: d.getTime(), label: fmtDateShort.format(d) });
        d.setDate(d.getDate() + dayStep);
      }
      return ticks;
    }
    const spanMonths = spanDays / 30.44;
    const mStep = [1, 2, 3, 6, 12].find((s) => spanMonths / s <= maxTicks) || 12;
    const d = new Date(t0);
    d.setHours(0, 0, 0, 0);
    d.setDate(1);
    if (d.getTime() < t0) d.setMonth(d.getMonth() + 1);
    while (d.getMonth() % mStep !== 0) d.setMonth(d.getMonth() + 1);
    let first = true;
    while (d.getTime() <= t1) {
      const showYear = first || d.getMonth() === 0 || mStep >= 12;
      ticks.push({ t: d.getTime(), label: showYear ? fmtMonthYear.format(d) : fmtMonth.format(d) });
      first = false;
      d.setMonth(d.getMonth() + mStep);
    }
    return ticks;
  }

  function lineKey(color) {
    const k = document.createElement('span');
    k.className = 'line-key';
    if (color) k.style.background = color;
    else k.classList.add('blank');
    return k;
  }

  function renderLegend(el, series) {
    el.textContent = '';
    series.forEach((s) => {
      const item = document.createElement('span');
      item.className = 'legend-item';
      item.appendChild(lineKey(s.color));
      item.appendChild(document.createTextNode(s.label));
      el.appendChild(item);
    });
  }

  /* cfg: { series: [{label, color, points: [{t, v, e}]}], format(v), ariaLabel, emptyText, minSpan, extraRows(e), band: [i, j] }
     opts: { animate: draw the lines in, highlightT: timestamp of a reading to pop } */
  function drawChart(host, cfg, opts) {
    const width = Math.max(280, Math.floor(host.clientWidth || 600));
    charts.set(host, { cfg, width });
    host.textContent = '';
    const anim = !!(opts && opts.animate) && motionOn();
    const highlightT = (opts && opts.highlightT) || null;

    const series = cfg.series;
    const all = series.flatMap((s) => s.points);
    if (!all.length) {
      const p = document.createElement('p');
      p.className = 'chart-empty';
      p.textContent = cfg.emptyText;
      host.appendChild(p);
      return;
    }

    const W = width;
    const H = 260;
    const M = { t: 14, r: 46, b: 30, l: 44 };
    const pw = W - M.l - M.r;
    const ph = H - M.t - M.b;

    // X domain
    let t0 = Infinity, t1 = -Infinity;
    all.forEach((p) => { if (p.t < t0) t0 = p.t; if (p.t > t1) t1 = p.t; });
    const tLatest = t1;
    if (t1 - t0 < DAY_MS) {
      const mid = (t0 + t1) / 2;
      t0 = mid - DAY_MS / 2;
      t1 = mid + DAY_MS / 2;
    } else {
      const padT = (t1 - t0) * 0.03;
      t0 -= padT;
      t1 += padT;
    }

    // Y domain
    let vmin = Infinity, vmax = -Infinity;
    all.forEach((p) => { if (p.v < vmin) vmin = p.v; if (p.v > vmax) vmax = p.v; });
    const minSpan = cfg.minSpan || 10;
    if (vmax - vmin < minSpan) {
      const mid = (vmax + vmin) / 2;
      vmin = mid - minSpan / 2;
      vmax = mid + minSpan / 2;
    }
    const padV = (vmax - vmin) * 0.08;
    vmin = Math.max(0, vmin - padV);
    vmax += padV;
    const ys = yScale(vmin, vmax, Math.max(3, Math.min(6, Math.round(ph / 42))));

    const x = (t) => M.l + ((t - t0) / (t1 - t0)) * pw;
    const y = (v) => M.t + ph - ((v - ys.lo) / (ys.hi - ys.lo)) * ph;

    const svg = svgEl('svg', {
      width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'chart-svg',
      role: 'img', tabindex: '0', 'aria-label': cfg.ariaLabel,
    });

    // Grid and axes
    const gAxis = svgEl('g', null, svg);
    ys.ticks.forEach((v) => {
      const yy = Math.round(y(v)) + 0.5;
      if (v !== ys.lo) svgEl('line', { x1: M.l, x2: M.l + pw, y1: yy, y2: yy, class: 'gridline' }, gAxis);
      const tx = svgEl('text', { x: M.l - 8, y: yy + 4, class: 'tick', 'text-anchor': 'end' }, gAxis);
      tx.textContent = fmtTick(v, ys.step);
    });
    const by = Math.round(y(ys.lo)) + 0.5;
    svgEl('line', { x1: M.l, x2: M.l + pw, y1: by, y2: by, class: 'baseline' }, gAxis);
    xTicks(t0, t1, Math.max(2, Math.floor(pw / 78))).forEach((tk) => {
      const tx = svgEl('text', { x: x(tk.t), y: M.t + ph + 20, class: 'tick', 'text-anchor': 'middle' }, gAxis);
      tx.textContent = tk.label;
    });

    // Soft band between two paired series (systolic to diastolic)
    let bandEl = null;
    if (cfg.band) {
      const [ia, ib] = cfg.band;
      const a = series[ia].points, b = series[ib].points;
      if (a.length > 1 && a.length === b.length) {
        const pt = (p) => `${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`;
        const gid = `band-grad-${host.id}`;
        const defs = svgEl('defs', null, svg);
        const grad = svgEl('linearGradient', { id: gid, x1: '0', y1: '0', x2: '0', y2: '1' }, defs);
        const s1 = svgEl('stop', { offset: '0' }, grad);
        s1.style.stopColor = series[ia].color;
        s1.style.stopOpacity = '0.16';
        const s2 = svgEl('stop', { offset: '1' }, grad);
        s2.style.stopColor = series[ib].color;
        s2.style.stopOpacity = '0.10';
        bandEl = svgEl('polygon', { points: a.map(pt).concat(b.slice().reverse().map(pt)).join(' '), class: 'band', fill: `url(#${gid})` }, svg);
      }
    }

    // Lines and dots
    const gData = svgEl('g', null, svg);
    const drawn = [];
    series.forEach((s, si) => {
      const pts = s.points;
      if (!pts.length) return;
      const rec = { path: null, dots: [] };
      if (pts.length > 1) {
        const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
        const path = svgEl('path', { d, class: 'series-line' }, gData);
        path.style.stroke = s.color;
        path.style.color = s.color;
        rec.path = path;
      }
      const last = pts[pts.length - 1];
      if (motionOn() && last.t === tLatest) {
        // a slow "live" ripple on the most recent reading
        const halo = svgEl('circle', { cx: x(last.t).toFixed(1), cy: y(last.v).toFixed(1), r: 4, class: 'halo' }, gData);
        halo.style.stroke = s.color;
        halo.style.animationDelay = `${si * 0.35}s`;
      }
      const dotPts = pts.length <= 45 ? pts.slice() : [last];
      if (highlightT && pts.length > 45) {
        const hp = pts.find((p) => p.t === highlightT);
        if (hp && hp !== last) dotPts.push(hp);
      }
      dotPts.forEach((p) => {
        const c = svgEl('circle', { cx: x(p.t).toFixed(1), cy: y(p.v).toFixed(1), r: 4, class: 'series-dot' }, gData);
        c.style.fill = s.color;
        if (highlightT && p.t === highlightT && motionOn()) c.classList.add('dot-pop');
        rec.dots.push({ el: c, x: x(p.t) });
      });
      drawn.push(rec);
    });

    // Direct value labels at each line's end (skipped when they would collide)
    const ends = series
      .filter((s) => s.points.length)
      .map((s) => { const p = s.points[s.points.length - 1]; return { p, xx: x(p.t), yy: y(p.v) }; })
      .sort((a, b) => a.yy - b.yy);
    const placed = [];
    ends.forEach((L) => {
      if (placed.some((P) => Math.abs(P.yy - L.yy) < 14 && Math.abs(P.xx - L.xx) < 44)) return;
      placed.push(L);
      const tx = svgEl('text', { x: (L.xx + 8).toFixed(1), y: (L.yy + 4).toFixed(1), class: 'end-label' }, svg);
      tx.textContent = cfg.format(L.p.v);
    });

    // Hover layer: crosshair snaps to the nearest reading; tooltip lists every series
    const times = [...new Set(all.map((p) => p.t))].sort((a, b) => a - b);
    const hover = svgEl('g', { class: 'hover' }, svg);
    hover.style.display = 'none';
    const hLine = svgEl('line', { x1: 0, x2: 0, y1: M.t, y2: M.t + ph, class: 'crosshair' }, hover);
    const hDots = series.map((s) => {
      const c = svgEl('circle', { cx: 0, cy: 0, r: 5, class: 'hover-dot' }, hover);
      c.style.fill = s.color;
      return c;
    });
    svgEl('rect', { x: M.l - 6, y: 0, width: pw + 12, height: M.t + ph, class: 'overlay' }, svg);

    const tip = document.createElement('div');
    tip.className = 'chart-tip';
    tip.hidden = true;

    let current = -1;
    function show(i) {
      current = i;
      const t = times[i];
      const xx = x(t);
      hLine.style.transform = `translateX(${xx}px)`; // transforms let the crosshair glide
      tip.textContent = '';
      let headEntry = null;
      const rows = [];
      series.forEach((s, si) => {
        const p = s.points.find((q) => q.t === t);
        if (p) {
          headEntry = headEntry || p.e;
          hDots[si].style.display = '';
          hDots[si].style.transform = `translate(${xx}px, ${y(p.v)}px)`;
        } else {
          hDots[si].style.display = 'none';
        }
        rows.push({ color: s.color, value: p ? cfg.format(p.v) : '—', label: s.label });
      });
      if (cfg.extraRows && headEntry) rows.push(...cfg.extraRows(headEntry));

      const head = document.createElement('div');
      head.className = 'tip-head';
      head.textContent = headEntry ? formatWhen(headEntry, true) : '';
      tip.appendChild(head);
      rows.forEach((r) => {
        const row = document.createElement('div');
        row.className = 'tip-row';
        row.appendChild(lineKey(r.color));
        const strong = document.createElement('strong');
        strong.textContent = r.value;
        const span = document.createElement('span');
        span.textContent = r.label;
        row.appendChild(strong);
        row.appendChild(span);
        tip.appendChild(row);
      });
      hover.style.display = '';
      tip.hidden = false;
      const tw = tip.offsetWidth;
      let left = xx + 14;
      if (left + tw > W - 2) left = xx - 14 - tw;
      if (left < 0) left = 0;
      tip.style.left = `${left}px`;
      tip.style.top = `${M.t}px`;
    }
    function hide() {
      current = -1;
      hover.style.display = 'none';
      tip.hidden = true;
    }
    function nearestIndex(px) {
      let best = 0, bestD = Infinity;
      for (let i = 0; i < times.length; i++) {
        const d = Math.abs(x(times[i]) - px);
        if (d < bestD) { bestD = d; best = i; }
      }
      return best;
    }
    function onPointer(ev) {
      const r = svg.getBoundingClientRect();
      const px = (ev.clientX - r.left) * (W / r.width);
      const py = (ev.clientY - r.top) * (H / r.height);
      if (px < M.l - 10 || px > M.l + pw + 10 || py > M.t + ph + 4) { hide(); return; }
      const i = nearestIndex(px);
      if (i !== current) show(i);
    }
    svg.addEventListener('pointermove', onPointer);
    svg.addEventListener('pointerdown', onPointer);
    svg.addEventListener('pointerleave', hide);
    svg.addEventListener('focus', () => show(times.length - 1));
    svg.addEventListener('blur', hide);
    svg.addEventListener('keydown', (ev) => {
      let i = current < 0 ? times.length - 1 : current;
      if (ev.key === 'ArrowLeft') i = Math.max(0, i - 1);
      else if (ev.key === 'ArrowRight') i = Math.min(times.length - 1, i + 1);
      else if (ev.key === 'Home') i = 0;
      else if (ev.key === 'End') i = times.length - 1;
      else if (ev.key === 'Escape') { hide(); return; }
      else return;
      ev.preventDefault();
      show(i);
    });

    host.appendChild(svg);
    host.appendChild(tip);

    // Draw-in: lines trace left to right like an ECG sweep, dots pop as the trace reaches them.
    if (anim) {
      const DRAW = 1000;
      const base = (opts && opts.delay) || 0;
      drawn.forEach((rec, k) => {
        const delay = base + k * 120;
        if (rec.path) {
          const len = rec.path.getTotalLength();
          rec.path.style.strokeDasharray = `${len} ${len}`;
          rec.path.style.strokeDashoffset = String(len);
          rec.path.style.animation = `chart-draw ${DRAW}ms linear ${delay}ms forwards`;
          rec.path.addEventListener('animationend', () => {
            rec.path.style.strokeDasharray = '';
            rec.path.style.strokeDashoffset = '';
            rec.path.style.animation = '';
          }, { once: true });
        }
        rec.dots.forEach((d) => {
          const at = delay + ((d.x - M.l) / pw) * DRAW;
          d.el.style.animation = `chart-dot 0.38s cubic-bezier(.3,1.6,.5,1) ${Math.round(at)}ms both`;
        });
      });
      svg.querySelectorAll('.halo').forEach((h, i) => { h.style.animationDelay = `${base + DRAW + i * 350}ms`; });
      if (bandEl) bandEl.style.animation = `chart-fade 0.8s ease ${base + DRAW * 0.45}ms both`;
      svg.querySelectorAll('.end-label').forEach((el) => { el.style.animation = `chart-fade 0.4s ease ${base + DRAW + 100}ms both`; });
    }
  }

  function renderCharts(list, opts) {
    const asc = list.slice().sort(byTimeAsc);
    const rangeTxt = RANGE_TEXT[state.settings.range];

    drawDaily($('#daily-chart'), list, opts);

    const pulseEntries = asc.filter((e) => e.pulse != null);
    drawChart($('#pulse-chart'), {
      series: [{ label: 'Pulse', color: 'var(--series-1)', points: pulseEntries.map((e) => ({ t: entryTime(e), v: e.pulse, e })) }],
      format: (v) => String(Math.round(v)),
      minSpan: 20,
      ariaLabel: `Pulse chart, ${pulseEntries.length} readings, ${rangeTxt}. Use left and right arrow keys to step through readings. All values are also in the history table.`,
      emptyText: state.entries.some((e) => e.pulse != null)
        ? `No pulse readings ${inRangeTxt(rangeTxt)}.`
        : 'Your pulse will appear here once you log a reading with the PULSE number.',
      extraRows: (e) => {
        const rows = [];
        if (hasBP(e)) rows.push({ color: null, value: `${Math.round(e.sys)}/${Math.round(e.dia)}`, label: 'SYS/DIA' });
        if (e.irregular) rows.push({ color: null, value: '♡', label: 'Irregular heartbeat symbol' });
        return rows;
      },
    }, opts);

    // Cholesterol stays out of the way until you log some.
    const anyLipids = state.entries.some(hasLipids);
    $('#chol-card').hidden = !anyLipids;
    $('#chart-grid').classList.toggle('single', !anyLipids);
    if (!anyLipids) { charts.delete($('#chol-chart')); return; }
    const lipidEntries = asc.filter(hasLipids);
    const cholSeries = LIPIDS.map((l) => ({
      label: l.label,
      color: l.color,
      points: lipidEntries.filter((e) => e[l.key] != null).map((e) => ({ t: entryTime(e), v: toDisplay(l.key, e[l.key]), e })),
    }));
    renderLegend($('#chol-legend'), cholSeries);
    drawChart($('#chol-chart'), {
      series: cholSeries,
      format: fmtDisplayValue,
      minSpan: isMmol() ? 1 : 40,
      ariaLabel: `Cholesterol chart in ${unitLabel()}, ${lipidEntries.length} readings, ${rangeTxt}. Use left and right arrow keys to step through readings. All values are also in the history table.`,
      emptyText: `No cholesterol readings ${inRangeTxt(rangeTxt)}.`,
    }, opts);
  }

  // ---------- Health verdict (top of the daily blood pressure panel) ----------
  const VERDICT_TEXT = {
    Normal: 'This is in the healthy range. Keep doing what you are doing.',
    Elevated: 'A little above ideal. Less salt, regular activity and good sleep can bring it down.',
    Low: 'Lower than usual. That is often fine, but tell your doctor if you feel dizzy or faint.',
    'High, stage 1': 'Above the healthy range. Worth talking about with your doctor at your next visit.',
    'High, stage 2': 'Well above the healthy range. Please talk to your doctor about these readings.',
    'Hypertensive crisis': 'Very high. If you have chest pain, shortness of breath, weakness or vision changes, call emergency services now.',
  };
  // Where each level sits on the gauges (mmHg)
  const SYS_BANDS = [
    { to: 90, level: 'warning', label: 'Low' }, { to: 120, level: 'good', label: 'Normal' },
    { to: 130, level: 'warning', label: 'Elevated' }, { to: 140, level: 'serious', label: 'Stage 1' },
    { to: 180, level: 'critical', label: 'Stage 2' }, { to: 200, level: 'crisis', label: 'Crisis' },
  ];
  const DIA_BANDS = [
    { to: 60, level: 'warning', label: 'Low' }, { to: 80, level: 'good', label: 'Normal' },
    { to: 90, level: 'serious', label: 'Stage 1' }, { to: 120, level: 'critical', label: 'Stage 2' },
    { to: 130, level: 'crisis', label: 'Crisis' },
  ];

  function gauge(name, value, bands, lo) {
    const wrap = document.createElement('div');
    wrap.className = 'gauge';
    const head = document.createElement('div');
    head.className = 'gauge-head';
    const n = document.createElement('span');
    n.textContent = name;
    const v = document.createElement('strong');
    v.textContent = `${value} mmHg`;
    head.append(n, v);
    wrap.appendChild(head);
    const track = document.createElement('div');
    track.className = 'gauge-track';
    track.setAttribute('aria-hidden', 'true');
    // Each band gets a readable width (not to scale); the marker is placed proportionally inside its band.
    const weight = (b) => (b.label === 'Normal' || b.label === 'Stage 2' ? 1.5 : 1);
    const totalW = bands.reduce((t, b) => t + weight(b), 0);
    let from = lo, acc = 0, pos = 1;
    bands.forEach((b, i) => {
      const last = i === bands.length - 1;
      if (pos === 1 && (value < b.to || last)) {
        const f = Math.min(1, Math.max(0, (value - from) / (b.to - from)));
        pos = (acc + f * weight(b)) / totalW;
      }
      acc += weight(b);
      const seg = document.createElement('span');
      seg.className = `gauge-seg lvl-${b.level}`;
      seg.style.flexGrow = weight(b);
      const lab = document.createElement('span');
      lab.textContent = b.label;
      seg.appendChild(lab);
      if (value >= from && (value < b.to || b === bands[bands.length - 1])) seg.classList.add('here');
      track.appendChild(seg);
      from = b.to;
    });
    const marker = document.createElement('span');
    marker.className = 'gauge-marker';
    marker.style.left = `${(pos * 100).toFixed(1)}%`;
    track.appendChild(marker);
    wrap.appendChild(track);
    return wrap;
  }

  function renderVerdict(list) {
    const el = $('#bp-verdict');
    if (!el) return;
    el.textContent = '';
    const bp = list.filter(hasBP);
    const rangeTxt = RANGE_TEXT[state.settings.range];
    if (!bp.length) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    const sys = Math.round(avg(bp.map((e) => e.sys)));
    const dia = Math.round(avg(bp.map((e) => e.dia)));
    const cls = classifyBP(sys, dia);
    const crisisAny = bp.some((e) => classifyBP(e.sys, e.dia).crisis);
    el.dataset.level = cls.level;

    const top = document.createElement('div');
    top.className = 'verdict-top';
    top.appendChild(statusIcon(cls.level, 40));
    const txt = document.createElement('div');
    const kick = document.createElement('p');
    kick.className = 'verdict-kicker';
    kick.textContent = state.settings.range === '1' ? "Today's blood pressure" : `Your blood pressure, ${rangeTxt}`;
    const h = document.createElement('p');
    h.className = 'verdict-head';
    h.textContent = cls.label;
    const avgLine = document.createElement('p');
    avgLine.className = 'verdict-avg';
    avgLine.textContent = `${bp.length === 1 ? 'Reading' : 'Average'} ${sys}/${dia} mmHg${bp.length > 1 ? ` from ${bp.length} readings` : ''}`;
    const meaning = document.createElement('p');
    meaning.className = 'verdict-meaning';
    meaning.textContent = VERDICT_TEXT[cls.label] || '';
    txt.append(kick, h, avgLine, meaning);
    top.appendChild(txt);
    el.appendChild(top);

    if (crisisAny && !cls.crisis) {
      const warn = document.createElement('p');
      warn.className = 'verdict-warn';
      warn.appendChild(statusIcon('critical', 14));
      warn.append(' At least one reading was in the crisis range (above 180/120). Please talk to your doctor about it.');
      el.appendChild(warn);
    }

    const gauges = document.createElement('div');
    gauges.className = 'gauges';
    gauges.appendChild(gauge('Systolic (SYS, top number)', sys, SYS_BANDS, 70));
    gauges.appendChild(gauge('Diastolic (DIA, bottom number)', dia, DIA_BANDS, 40));
    el.appendChild(gauges);

    // Quick facts
    const facts = document.createElement('ul');
    facts.className = 'verdict-facts';
    const fact = (label, value, tone) => {
      const li = document.createElement('li');
      if (tone) li.dataset.tone = tone;
      const v = document.createElement('strong');
      v.textContent = value;
      const l = document.createElement('span');
      l.textContent = label;
      li.append(v, l);
      facts.appendChild(li);
    };
    const normal = bp.filter((e) => classifyBP(e.sys, e.dia).level === 'good').length;
    fact('readings in the healthy range', `${normal} of ${bp.length}`, normal === bp.length ? 'good' : normal >= bp.length / 2 ? null : 'bad');
    const latest = latestOf(bp);
    const lc = classifyBP(latest.sys, latest.dia);
    fact(`latest (${formatWhen(latest, false)}), ${lc.label}`, `${latest.sys}/${latest.dia}`, lc.level === 'good' ? 'good' : lc.level === 'warning' ? null : 'bad');
    const prev = prevRange();
    if (prev) {
      const pb = state.entries.filter((e) => hasBP(e) && e.date >= prev.start && e.date <= prev.end);
      if (pb.length) {
        const ds = sys - Math.round(avg(pb.map((e) => e.sys)));
        const dd = dia - Math.round(avg(pb.map((e) => e.dia)));
        const sign = (v) => (v > 0 ? `▲ ${v}` : v < 0 ? `▼ ${-v}` : '±0');
        const better = ds + dd < 0, worse = ds + dd > 0;
        fact(`vs ${PREV_TEXT[state.settings.range]} (SYS / DIA)`, `${sign(ds)} / ${sign(dd)}`, better ? 'good' : worse ? 'bad' : null);
      }
    }
    if (state.settings.range !== '1') {
      const days = new Set(bp.map((e) => e.date)).size;
      const total = RANGE_DAYS[state.settings.range] || Math.round((Date.now() - parseYmd(bp.reduce((m, e) => (e.date < m ? e.date : m), '9999')).getTime()) / DAY_MS) + 1;
      fact('days measured', `${days} of ${total}`);
    }
    el.appendChild(facts);
  }

  // ---------- Daily blood pressure chart ----------
  function renderDailyLegend() {
    const el = $('#daily-legend');
    el.textContent = '';
    LEVELS.forEach((l) => {
      const item = document.createElement('span');
      item.className = 'legend-item';
      item.appendChild(statusIcon(l.level, 13));
      item.appendChild(document.createTextNode(l.label));
      el.appendChild(item);
    });
    const ref = document.createElement('span');
    ref.className = 'legend-item';
    const key = document.createElement('span');
    key.className = 'dash-key';
    ref.appendChild(key);
    ref.appendChild(document.createTextNode('Healthy limit (120 / 80)'));
    el.appendChild(ref);
  }

  /* Summarizes a group of readings: average SYS/DIA/PULSE and its level. */
  function summarizeSlot(s) {
    const r = s.readings.sort(byTimeAsc);
    if (!r.length) return s;
    s.sys = Math.round(avg(r.map((e) => e.sys)));
    s.dia = Math.round(avg(r.map((e) => e.dia)));
    const p = r.filter((e) => e.pulse != null);
    s.pulse = p.length ? Math.round(avg(p.map((e) => e.pulse))) : null;
    s.cls = classifyBP(s.sys, s.dia);
    s.irregular = r.some((e) => e.irregular);
    return s;
  }

  /* One slot per day of the range (empty days included, so gaps show).
     Long ranges, or too little room for a bar a day, use one slot per week instead. */
  function dailySlots(list, maxSlots) {
    const bp = list.filter(hasBP);
    if (state.settings.range === '1') {
      // Today: one bar per reading, labelled with its time
      const slots = bp.slice().sort(byTimeAsc).map((e) => {
        const d = parseYmd(e.date);
        return summarizeSlot({ from: e.date, to: e.date, date: d, readings: [e], label: e.time ? fmtTime.format(entryTime(e)) : 'No time' });
      });
      return { slots, weekly: false, perReading: true };
    }
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const n = RANGE_DAYS[state.settings.range];
    let start;
    if (n) {
      start = new Date(today);
      start.setDate(start.getDate() - (n - 1));
    } else {
      const first = bp.reduce((m, e) => (!m || e.date < m ? e.date : m), null);
      start = first ? parseYmd(first) : new Date(today);
    }
    const spanDays = Math.round((today - start) / DAY_MS) + 1;
    const weekly = spanDays > Math.min(92, Math.max(7, maxSlots));
    if (weekly) start.setDate(start.getDate() - ((start.getDay() + 6) % 7)); // weeks start on Monday
    const slots = [];
    const d = new Date(start);
    while (d <= today) {
      const to = new Date(d);
      if (weekly) to.setDate(to.getDate() + 6);
      slots.push({ from: ymd(d), to: ymd(to), date: new Date(d), readings: [] });
      d.setDate(d.getDate() + (weekly ? 7 : 1));
    }
    bp.forEach((e) => {
      const days = Math.round((parseYmd(e.date) - start) / DAY_MS);
      const i = weekly ? Math.floor(days / 7) : days;
      if (i >= 0 && i < slots.length) slots[i].readings.push(e);
    });
    slots.forEach(summarizeSlot);
    return { slots, weekly };
  }

  /* Made-up readings, drawn faintly before the first real one so you can see what the chart will show. */
  function exampleSlots() {
    const sys = [134, 131, 137, 129, 127, 132, 125, 128, 124, 121, 126, 119, 122, 117];
    const dia = [87, 84, 91, 83, 82, 85, 80, 82, 79, 78, 81, 76, 79, 76];
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return sys.map((v, k) => {
      const d = new Date(today);
      d.setDate(d.getDate() - (sys.length - 1 - k));
      return { from: ymd(d), to: ymd(d), date: d, readings: [], sys: v, dia: dia[k], pulse: 70, cls: classifyBP(v, dia[k]) };
    });
  }

  function drawDaily(host, list, opts) {
    const width = Math.max(280, Math.floor(host.clientWidth || 600));
    charts.set(host, { cfg: list, width, draw: drawDaily });
    host.textContent = '';
    host.classList.remove('is-example');
    renderDailyLegend();
    const anim = !!(opts && opts.animate) && motionOn();
    const rangeTxt = RANGE_TEXT[state.settings.range];

    const W = width;
    const H = 300;
    const M = { t: 24, r: 14, b: 42, l: 40 };
    const pw = W - M.l - M.r;
    const ph = H - M.t - M.b;

    const example = !state.entries.some(hasBP);
    let slots, weekly = false, perReading = false;
    if (example) {
      slots = exampleSlots();
    } else {
      ({ slots, weekly, perReading } = dailySlots(list, Math.floor(pw / 7)));
      if (!slots.some((s) => s.cls)) {
        renderVerdict(list);
        const p = document.createElement('p');
        p.className = 'chart-empty';
        p.textContent = `No blood pressure readings ${inRangeTxt(rangeTxt)}. Choose a longer range above to see older ones.`;
        host.appendChild(p);
        return;
      }
    }
    if (!example) renderVerdict(list); else renderVerdict([]);
    $('#daily-title').textContent = perReading ? "Today's blood pressure" : weekly ? 'Weekly blood pressure' : 'Daily blood pressure';
    $('#daily-sub').textContent = perReading
      ? 'Each bar is one reading, from DIA (bottom) up to SYS (top), in mmHg'
      : weekly
      ? "Each bar is one week's average, from DIA (bottom) up to SYS (top), in mmHg"
      : 'Each bar goes from DIA (bottom) up to SYS (top), in mmHg. Days with more than one reading show the average.';

    const data = slots.filter((s) => s.cls);
    const vmin = Math.max(0, Math.min(70, ...data.map((s) => s.dia)) - 8);
    const vmax = Math.max(130, ...data.map((s) => s.sys)) + 10;
    const ys = yScale(vmin, vmax, Math.max(3, Math.min(6, Math.round(ph / 44))));
    const y = (v) => M.t + ph - ((v - ys.lo) / (ys.hi - ys.lo)) * ph;
    const n = slots.length;
    const sw = pw / n;
    const cx = (i) => M.l + sw * (i + 0.5);
    const bw = Math.max(3, Math.min(perReading ? 48 : 34, sw * 0.58));
    const lastIdx = slots.reduce((m, s, i) => (s.cls ? i : m), -1);
    const latest = slots[lastIdx];

    const unitWord = weekly ? 'week' : 'day';
    const svg = svgEl('svg', {
      width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'chart-svg',
      role: 'img', tabindex: example ? '-1' : '0',
      'aria-label': example
        ? 'Example chart. Your daily blood pressure will appear here once you log a reading.'
        : `${weekly ? 'Weekly' : 'Daily'} blood pressure, ${rangeTxt}: ${data.length} ${unitWord}${data.length === 1 ? '' : 's'} with readings. Most recent: ${latest.sys}/${latest.dia} mmHg, ${latest.cls.label}. Use left and right arrow keys to step through the ${unitWord}s. All readings are also in the history table.`,
    });

    // Grid and y axis
    const gAxis = svgEl('g', null, svg);
    ys.ticks.forEach((v) => {
      const yy = Math.round(y(v)) + 0.5;
      if (v !== ys.lo) svgEl('line', { x1: M.l, x2: M.l + pw, y1: yy, y2: yy, class: 'gridline' }, gAxis);
      const tx = svgEl('text', { x: M.l - 8, y: yy + 4, class: 'tick', 'text-anchor': 'end' }, gAxis);
      tx.textContent = fmtTick(v, ys.step);
    });
    const by = Math.round(y(ys.lo)) + 0.5;
    svgEl('line', { x1: M.l, x2: M.l + pw, y1: by, y2: by, class: 'baseline' }, gAxis);

    // Day / week labels along the bottom; the last slot is today
    const tYmd = todayYmd();
    if (perReading) {
      slots.forEach((s, i) => {
        const a = svgEl('text', { x: cx(i), y: M.t + ph + 17, class: 'tick', 'text-anchor': 'middle' }, gAxis);
        a.textContent = s.label;
      });
    } else if (!weekly && sw >= 40) {
      slots.forEach((s, i) => {
        const isToday = s.from === tYmd;
        const a = svgEl('text', { x: cx(i), y: M.t + ph + 17, class: `tick${isToday ? ' today' : ''}`, 'text-anchor': 'middle' }, gAxis);
        a.textContent = isToday ? 'Today' : fmtWeekday.format(s.date);
        const b = svgEl('text', { x: cx(i), y: M.t + ph + 32, class: `tick${isToday ? ' today' : ''}`, 'text-anchor': 'middle' }, gAxis);
        b.textContent = fmtDateShort.format(s.date);
      });
    } else {
      const step = Math.max(1, Math.ceil(64 / sw));
      for (let i = n - 1; i >= 0; i -= step) {
        const s = slots[i];
        const isToday = !weekly && s.from === tYmd;
        const xx = Math.min(Math.max(cx(i), M.l + 18), M.l + pw - 18);
        const a = svgEl('text', { x: xx, y: M.t + ph + 18, class: `tick${isToday ? ' today' : ''}`, 'text-anchor': 'middle' }, gAxis);
        a.textContent = isToday ? 'Today' : fmtDateShort.format(s.date);
      }
    }

    // Hover highlight sits behind the bars
    const gHover = svgEl('g', null, svg);
    const hl = svgEl('rect', { x: 0, y: M.t - 12, width: sw, height: ph + 12, rx: 6, class: 'col-hover' }, gHover);
    hl.style.display = 'none';

    // Healthy limits: dashed lines behind the bars, their labels in front
    const refs = [[120, 'SYS: healthy below 120'], [80, 'DIA: healthy below 80']].filter(([v]) => v > ys.lo && v < ys.hi);
    refs.forEach(([v]) => {
      const yy = Math.round(y(v)) + 0.5;
      svgEl('line', { x1: M.l, x2: M.l + pw, y1: yy, y2: yy, class: 'refline' }, svg);
    });

    // Bars: DIA (bottom) to SYS (top), colored by level
    const gBars = svgEl('g', null, svg);
    const bars = [];
    let highlightIdx = -1;
    if (opts && opts.highlightT) {
      const hy = ymd(new Date(opts.highlightT));
      highlightIdx = slots.findIndex((s) => s.from <= hy && hy <= s.to);
    }
    slots.forEach((s, i) => {
      if (!s.cls) {
        if (!weekly && sw >= 12) svgEl('circle', { cx: cx(i), cy: by - 5, r: 1.6, class: 'nodata' }, gBars);
        return;
      }
      const top = y(s.sys), bot = y(s.dia);
      if (i === lastIdx && !example && motionOn()) {
        // soft glow pulsing behind the most recent day's bar
        const aura = svgEl('rect', {
          x: (cx(i) - bw / 2 - 3).toFixed(1), y: (top - 3).toFixed(1), width: (bw + 6).toFixed(1),
          height: (Math.max(2, bot - top) + 6).toFixed(1), rx: Math.min(7, bw / 2 + 3).toFixed(1), class: 'bar-aura',
        }, gBars);
        aura.style.fill = LEVEL_COLOR[s.cls.level];
      }
      const r = svgEl('rect', {
        x: (cx(i) - bw / 2).toFixed(1), y: top.toFixed(1), width: bw.toFixed(1), height: Math.max(2, bot - top).toFixed(1),
        rx: Math.min(4, bw / 2).toFixed(1), class: 'bar',
      }, gBars);
      r.style.fill = LEVEL_COLOR[s.cls.level];
      if (i === highlightIdx && motionOn() && !anim) r.classList.add('bar-pop');
      bars.push(r);
    });

    refs.forEach(([v, text]) => {
      const tx = svgEl('text', { x: M.l + 6, y: Math.round(y(v)) - 5, class: 'ref-label' }, svg);
      tx.textContent = text;
    });

    // Numbers: on every bar when there is room, otherwise on the most recent one
    const labels = [];
    const label = (x, yy, text, cls, anchor) => {
      const t = svgEl('text', { x: x.toFixed(1), y: yy.toFixed(1), class: cls, 'text-anchor': anchor || 'middle' }, svg);
      t.textContent = text;
      labels.push(t);
    };
    if (sw >= 30) {
      slots.forEach((s, i) => {
        if (!s.cls) return;
        label(cx(i), y(s.sys) - 6, String(s.sys), 'bar-label');
        label(cx(i), y(s.dia) + 15, String(s.dia), 'bar-label dia');
      });
    } else if (latest) {
      label(Math.min(cx(lastIdx) + bw / 2, M.l + pw), y(latest.sys) - 7, `${latest.sys}/${latest.dia}`, 'bar-label', 'end');
    }

    host.appendChild(svg);

    if (anim) {
      const base = (opts && opts.delay) || 0;
      const stepMs = Math.min(40, 700 / Math.max(1, bars.length));
      bars.forEach((b, k) => {
        b.classList.add('grow');
        b.style.animationDelay = `${Math.round(base + k * stepMs)}ms`;
      });
      const after = Math.round(base + bars.length * stepMs + 250);
      labels.forEach((t) => { t.style.animation = `chart-fade 0.4s ease ${after}ms both`; });
    }

    if (example) {
      host.classList.add('is-example');
      const badge = document.createElement('div');
      badge.className = 'example-badge';
      const span = document.createElement('span');
      span.textContent = 'Example: your readings will appear here, one bar per day';
      badge.appendChild(span);
      host.appendChild(badge);
      return;
    }

    // Hover / keyboard: a tooltip for the day under the pointer
    svgEl('rect', { x: M.l, y: 0, width: pw, height: M.t + ph, class: 'hit' }, svg);
    const tip = document.createElement('div');
    tip.className = 'chart-tip';
    tip.hidden = true;
    host.appendChild(tip);

    const tipRow = (value, text) => {
      const row = document.createElement('div');
      row.className = 'tip-row';
      const strong = document.createElement('strong');
      strong.textContent = value;
      const span = document.createElement('span');
      span.textContent = text;
      row.appendChild(strong);
      row.appendChild(span);
      return row;
    };
    let current = -1;
    function show(i) {
      current = i;
      const s = slots[i];
      hl.setAttribute('x', (M.l + sw * i).toFixed(1));
      hl.style.display = '';
      tip.textContent = '';
      const head = document.createElement('div');
      head.className = 'tip-head';
      head.textContent = perReading ? `Today, ${s.label}` : weekly ? `Week of ${fmtDate.format(s.date)}` : fmtWeekdayDate.format(s.date);
      tip.appendChild(head);
      if (!s.cls) {
        tip.appendChild(tipRow('—', 'No reading'));
      } else {
        const pill = document.createElement('div');
        pill.className = 'tip-pill';
        pill.appendChild(statusPill(s.cls));
        tip.appendChild(pill);
        const many = s.readings.length > 1;
        tip.appendChild(tipRow(`${s.sys}/${s.dia}`, many ? `average of ${s.readings.length} readings` : 'SYS/DIA mmHg'));
        if (s.pulse != null) tip.appendChild(tipRow(String(s.pulse), many ? 'average pulse /min' : 'pulse /min'));
        if (s.irregular) tip.appendChild(tipRow('♡', 'Irregular heartbeat symbol shown'));
        if (many) {
          const listEl = document.createElement('div');
          listEl.className = 'tip-list';
          s.readings.slice(0, 6).forEach((e) => {
            const row = document.createElement('div');
            const t = document.createElement('span');
            t.className = 't';
            const when = parseYmd(e.date);
            let txt = weekly ? fmtDateShort.format(when) : '';
            if (e.time) {
              const [h, mi] = e.time.split(':').map(Number);
              when.setHours(h, mi);
              txt = (txt ? `${txt}, ` : '') + fmtTime.format(when);
            }
            t.textContent = txt || 'No time';
            const v = document.createElement('span');
            v.textContent = `${Math.round(e.sys)}/${Math.round(e.dia)}${e.irregular ? ' ♡' : ''}`;
            row.appendChild(t);
            row.appendChild(v);
            listEl.appendChild(row);
          });
          if (s.readings.length > 6) {
            const more = document.createElement('div');
            more.className = 't';
            more.textContent = `and ${s.readings.length - 6} more`;
            listEl.appendChild(more);
          }
          tip.appendChild(listEl);
        }
      }
      tip.hidden = false;
      const tw = tip.offsetWidth;
      let left = cx(i) + bw / 2 + 12;
      if (left + tw > W - 2) left = cx(i) - bw / 2 - 12 - tw;
      if (left < 0) left = 0;
      tip.style.left = `${left}px`;
      tip.style.top = `${M.t}px`;
    }
    function hide() {
      current = -1;
      hl.style.display = 'none';
      tip.hidden = true;
    }
    function onPointer(ev) {
      const r = svg.getBoundingClientRect();
      const px = (ev.clientX - r.left) * (W / r.width);
      const py = (ev.clientY - r.top) * (H / r.height);
      if (px < M.l || px > M.l + pw || py > M.t + ph + 4) { hide(); return; }
      const i = Math.min(n - 1, Math.max(0, Math.floor((px - M.l) / sw)));
      if (i !== current) show(i);
    }
    svg.addEventListener('pointermove', onPointer);
    svg.addEventListener('pointerdown', onPointer);
    svg.addEventListener('pointerleave', hide);
    svg.addEventListener('focus', () => show(lastIdx));
    svg.addEventListener('blur', hide);
    svg.addEventListener('keydown', (ev) => {
      let i = current < 0 ? lastIdx : current;
      if (ev.key === 'ArrowLeft') i = Math.max(0, i - 1);
      else if (ev.key === 'ArrowRight') i = Math.min(n - 1, i + 1);
      else if (ev.key === 'Home') i = 0;
      else if (ev.key === 'End') i = n - 1;
      else if (ev.key === 'Escape') { hide(); return; }
      else return;
      ev.preventDefault();
      show(i);
    });
  }

  // ---------- Tiles ----------
  function latestOf(list) {
    let best = null;
    // ">=" so that of two readings logged in the same minute, the one entered last wins
    for (const e of list) if (!best || entryTime(e) >= entryTime(best)) best = e;
    return best;
  }
  function avg(nums) {
    return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
  }
  function streakInfo() {
    const days = new Set(state.entries.map((e) => e.date));
    const d = new Date();
    const loggedToday = days.has(ymd(d));
    if (!loggedToday) d.setDate(d.getDate() - 1);
    let n = 0;
    while (days.has(ymd(d))) { n++; d.setDate(d.getDate() - 1); }
    return { n, loggedToday };
  }

  /* Numbers in tiles count up from their previous value (or from zero on first load). */
  const tileMemory = new Map();
  const NUM_RE = /\d+(?:\.\d+)?/g;
  function setCounting(el, key, text, tile) {
    const prev = tileMemory.get(key);
    tileMemory.set(key, text);
    const to = text.match(NUM_RE);
    if (!motionOn() || !to || prev === text) { el.textContent = text; return; }
    let from = prev ? prev.match(NUM_RE) : null;
    if (!from || from.length !== to.length) from = to.map(() => '0');
    if (prev !== undefined) tile.classList.add('bump');
    const parts = text.split(/(\d+(?:\.\d+)?)/);
    const decimals = to.map((n) => (n.split('.')[1] || '').length);
    const start = performance.now();
    const dur = prev !== undefined ? 650 : 1000;
    el.classList.add('counting');
    const frame = (now) => {
      if (!el.isConnected && now !== start) return;
      const k = Math.min(1, (now - start) / dur);
      const e = 1 - Math.pow(1 - k, 3);
      let j = 0;
      el.textContent = parts.map((p, i) => {
        if (i % 2 === 0) return p;
        const f = Number(from[j]), t = Number(to[j]), d = decimals[j];
        j++;
        return (f + (t - f) * e).toFixed(d);
      }).join('');
      if (k < 1) requestAnimationFrame(frame);
      else el.classList.remove('counting');
    };
    frame(start);
    requestAnimationFrame(frame);
    // Browsers pause animation frames in background tabs; make sure the real number always lands.
    setTimeout(() => {
      if (el.classList.contains('counting')) { el.textContent = text; el.classList.remove('counting'); }
    }, dur + 150);
  }

  function flameIcon() {
    const svg = svgEl('svg', { viewBox: '0 0 24 24', class: 'flame', 'aria-hidden': 'true', focusable: 'false' });
    svgEl('path', { class: 'outer', d: 'M12 1.5c.6 3.4-1.5 5.3-3.1 7.1C7.3 10.4 5.5 12.4 5.5 15.5a6.5 6.5 0 0013 0c0-2.6-1.2-4.5-2.4-6-.3 1.5-1.1 2.6-2.3 3.2.5-3.9-.6-8.2-1.8-11.2z' }, svg);
    svgEl('path', { class: 'inner', d: 'M12 11c-1 1.7-2.7 2.8-2.7 5.1a2.7 2.7 0 005.4 0c0-1.8-1.4-3.2-2.7-5.1z' }, svg);
    return svg;
  }

  function makeTile(o) {
    const tile = document.createElement('div');
    tile.className = 'tile';
    if (o.status) tile.dataset.level = o.status.level;
    const label = document.createElement('div');
    label.className = 'tile-label';
    label.textContent = o.label;
    tile.appendChild(label);

    const value = document.createElement('div');
    value.className = 'tile-value' + (o.muted ? ' muted' : '');
    const num = document.createElement('span');
    num.className = 'tile-num';
    value.appendChild(num);
    setCounting(num, o.key, o.value, tile);
    if (o.unit) {
      const u = document.createElement('span');
      u.className = 'tile-unit';
      u.textContent = o.unit;
      value.appendChild(u);
    }
    if (o.flame) value.appendChild(flameIcon());
    tile.appendChild(value);

    if (o.status) {
      const wrap = document.createElement('div');
      wrap.appendChild(statusPill(o.status));
      tile.appendChild(wrap);
    }
    if (o.delta) {
      const d = document.createElement('div');
      d.className = `tile-delta ${o.delta.tone}`;
      d.textContent = o.delta.text;
      tile.appendChild(d);
    }
    (o.subs || []).forEach((text) => {
      const s = document.createElement('div');
      s.className = 'tile-sub';
      s.textContent = text;
      tile.appendChild(s);
    });
    return tile;
  }

  function renderTiles(list) {
    const el = $('#tiles');
    el.textContent = '';
    const range = state.settings.range;
    const rangeTxt = RANGE_TEXT[range];
    const none = 'No data';

    // 1. Latest blood pressure
    const bp = list.filter(hasBP);
    const last = latestOf(bp);
    if (last) {
      const subs = [];
      subs.push((last.pulse != null ? `Pulse ${Math.round(last.pulse)} · ` : '') + formatWhen(last, false));
      const syms = [last.irregular ? '♡ Irregular heartbeat' : null, last.moved ? 'Body movement' : null].filter(Boolean);
      if (syms.length) subs.push(`Monitor showed: ${syms.join(', ')}`);
      el.appendChild(makeTile({ key: 'bp-latest', label: 'Latest blood pressure', value: `${Math.round(last.sys)}/${Math.round(last.dia)}`, unit: 'mmHg', status: classifyBP(last.sys, last.dia), subs }));
    } else {
      el.appendChild(makeTile({ key: 'bp-latest', label: 'Latest blood pressure', value: none, muted: true, subs: [`No readings ${inRangeTxt(rangeTxt)}`] }));
    }

    // 2. Average blood pressure for the range, with change vs the previous period
    if (bp.length) {
      const aS = avg(bp.map((e) => e.sys));
      const aD = avg(bp.map((e) => e.dia));
      let delta = null;
      const prev = prevRange();
      if (prev) {
        const prevBp = state.entries.filter((e) => hasBP(e) && e.date >= prev.start && e.date <= prev.end);
        if (prevBp.length) {
          const diff = aS - avg(prevBp.map((e) => e.sys));
          const r = Math.round(diff);
          if (r === 0) delta = { tone: 'flat', text: `Systolic unchanged vs ${PREV_TEXT[range]}` };
          else delta = { tone: r < 0 ? 'good' : 'bad', text: `${r < 0 ? '▼' : '▲'} ${Math.abs(r)} systolic vs ${PREV_TEXT[range]}` };
        }
      }
      el.appendChild(makeTile({
        key: 'bp-avg',
        label: `Average blood pressure, ${rangeTxt}`,
        value: `${Math.round(aS)}/${Math.round(aD)}`,
        unit: 'mmHg',
        status: classifyBP(Math.round(aS), Math.round(aD)),
        delta,
        subs: [`From ${bp.length} reading${bp.length === 1 ? '' : 's'}`],
      }));
    } else {
      el.appendChild(makeTile({ key: 'bp-avg', label: `Average blood pressure, ${rangeTxt}`, value: none, muted: true, subs: ['Log readings to see your average'] }));
    }

    // 3. Pulse
    const pl = list.filter((e) => e.pulse != null);
    if (pl.length) {
      const lastP = latestOf(pl);
      const irr = list.filter((e) => e.irregular).length;
      const subs = [`Latest ${Math.round(lastP.pulse)} · ${formatWhen(lastP, false)}`];
      if (irr) subs.push(`♡ Irregular heartbeat on ${irr} reading${irr === 1 ? '' : 's'}`);
      el.appendChild(makeTile({ key: 'pulse', label: `Average pulse, ${rangeTxt}`, value: String(Math.round(avg(pl.map((e) => e.pulse)))), unit: '/min', subs }));
    } else {
      el.appendChild(makeTile({ key: 'pulse', label: `Average pulse, ${rangeTxt}`, value: none, muted: true, subs: [`No readings ${inRangeTxt(rangeTxt)}`] }));
    }

    // Latest cholesterol (only once you've logged some)
    const lastL = latestOf(list.filter(hasLipids));
    if (lastL) {
      const mainKey = LIPIDS.find((l) => lastL[l.key] != null).key;
      const others = LIPIDS.filter((l) => l.key !== mainKey && lastL[l.key] != null)
        .map((l) => `${l.key === 'trig' ? 'Trig.' : l.label} ${fmtLipid(l.key, lastL[l.key])}`);
      const subs = [];
      if (others.length) subs.push(others.join(' · '));
      subs.push(formatWhen(lastL, false));
      el.appendChild(makeTile({
        key: `chol-${state.settings.unit}`,
        label: `Latest ${mainKey === 'total' ? 'total cholesterol' : LIPID[mainKey].name}`,
        value: fmtLipid(mainKey, lastL[mainKey]),
        unit: unitLabel(),
        status: classifyLipid(mainKey, lastL[mainKey]),
        subs,
      }));
    } else if (state.entries.some(hasLipids)) {
      el.appendChild(makeTile({ key: `chol-${state.settings.unit}`, label: 'Latest cholesterol', value: none, muted: true, subs: [`No readings ${inRangeTxt(rangeTxt)}`] }));
    }

    // 4. Logging streak (always based on every reading, not the range)
    const st = streakInfo();
    el.appendChild(makeTile({
      key: 'streak',
      label: 'Daily logging streak',
      value: `${st.n} day${st.n === 1 ? '' : 's'}`,
      flame: st.n >= 2,
      subs: [(st.loggedToday ? '✓ Logged today' : st.n > 0 ? 'Log today to keep your streak going' : 'Log a reading to start a streak')],
    }));

    [...el.children].forEach((t, i) => t.style.setProperty('--i', i));
  }

  // ---------- History table ----------
  function td(text, cls) {
    const c = document.createElement('td');
    if (cls) c.className = cls;
    if (text != null) c.textContent = text;
    return c;
  }

  /* The monitor's symbol (same drawing as on the form), with a text equivalent. */
  function symbolMark(kind, text) {
    const wrap = document.createElement('span');
    wrap.className = 'row-sym';
    wrap.title = text;
    const icon = $(`#f-${kind}`).parentElement.querySelector('svg');
    if (icon) wrap.appendChild(icon.cloneNode(true));
    const sr = document.createElement('span');
    sr.className = 'visually-hidden';
    sr.textContent = ` (${text})`;
    wrap.appendChild(sr);
    return wrap;
  }

  function renderHistory(list) {
    const body = $('#history-body');
    body.textContent = '';
    const rows = list.slice().reverse().sort(byTimeDesc); // reverse first: same-minute readings show newest first
    const empty = $('#history-empty');
    const table = $('#history-table');
    if (!rows.length) {
      empty.hidden = false;
      table.hidden = true;
      empty.textContent = state.entries.length
        ? `No readings ${inRangeTxt(RANGE_TEXT[state.settings.range])}. Choose a longer range above to see older ones.`
        : 'No readings yet. Log your first one above.';
      return;
    }
    empty.hidden = true;
    table.hidden = false;
    table.classList.toggle('no-lipids', !state.entries.some(hasLipids));

    for (const e of rows) {
      const tr = document.createElement('tr');
      tr.dataset.id = e.id;
      if (e.id === state.editingId) tr.classList.add('editing');
      if (e.id === state.flashId && motionOn()) tr.classList.add('flash');
      const d = parseYmd(e.date);
      tr.appendChild(td(fmtWeekdayDate.format(d)));
      let timeText = '—';
      if (e.time) {
        const [h, mi] = e.time.split(':').map(Number);
        d.setHours(h, mi);
        timeText = fmtTime.format(d);
      }
      tr.appendChild(td(timeText, e.time ? '' : 'dim'));
      const bpCell = td(hasBP(e) ? `${Math.round(e.sys)}/${Math.round(e.dia)}` : '—', 'num' + (hasBP(e) ? '' : ' dim'));
      if (e.irregular) bpCell.appendChild(symbolMark('irregular', 'Irregular heartbeat symbol shown'));
      if (e.moved) bpCell.appendChild(symbolMark('moved', 'Body movement symbol shown'));
      tr.appendChild(bpCell);

      const catCell = td(null);
      const cls = classifyBP(e.sys, e.dia);
      if (cls) catCell.appendChild(statusPill(cls));
      tr.appendChild(catCell);

      tr.appendChild(td(e.pulse != null ? String(Math.round(e.pulse)) : '—', 'num' + (e.pulse != null ? '' : ' dim')));

      LIPIDS.forEach((l) => {
        const v = e[l.key];
        const c = td(null, 'num' + (v == null ? ' dim' : ''));
        c.appendChild(document.createTextNode(fmtLipid(l.key, v)));
        if (v != null) {
          const lc = classifyLipid(l.key, v);
          if (lc && lc.level !== 'good') {
            const wrap = document.createElement('span');
            wrap.className = 'mini-status';
            wrap.title = `${l.name}: ${lc.label}`;
            wrap.appendChild(statusIcon(lc.level, 13));
            const sr = document.createElement('span');
            sr.className = 'visually-hidden';
            sr.textContent = ` (${lc.label})`;
            wrap.appendChild(sr);
            c.appendChild(wrap);
          }
        }
        tr.appendChild(c);
      });

      tr.appendChild(td(e.note || '', 'note'));

      const act = td(null, 'row-actions no-print');
      const when = formatWhen(e, true);
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn-icon';
      editBtn.textContent = 'Edit';
      editBtn.setAttribute('aria-label', `Edit reading from ${when}`);
      editBtn.addEventListener('click', () => startEdit(e.id));
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-icon danger';
      delBtn.textContent = 'Delete';
      delBtn.setAttribute('aria-label', `Delete reading from ${when}`);
      delBtn.addEventListener('click', () => deleteEntry(e.id));
      act.appendChild(editBtn);
      act.appendChild(delBtn);
      tr.appendChild(act);

      body.appendChild(tr);
    }
  }

  // ---------- Header bits ----------
  let wasLoggedToday = null;
  function renderTodayStatus() {
    const el = $('#today-status');
    const n = state.entries.filter((e) => e.date === todayYmd()).length;
    const justDone = n > 0 && wasLoggedToday === false;
    wasLoggedToday = n > 0;
    el.textContent = '';
    if (n) {
      el.className = 'today-status done' + (justDone ? ' just-done' : '');
      el.appendChild(statusIcon('good', 14));
      el.appendChild(document.createTextNode(`Logged today (${n} reading${n === 1 ? '' : 's'})`));
    } else {
      el.className = 'today-status';
      el.textContent = 'Nothing logged yet today';
    }
  }

  function renderUnitLabels() {
    document.querySelectorAll('[data-unit-label]').forEach((el) => { el.textContent = unitLabel(); });
    $('#unit-select').value = state.settings.unit;
    LIPIDS.forEach((l) => {
      const input = $(`#f-${l.key}`);
      input.placeholder = String(l.placeholder[isMmol() ? 1 : 0]);
    });
  }

  function renderRangeButtons() {
    document.querySelectorAll('#range-filter button').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.range === state.settings.range));
    });
    $('#print-range').textContent = `${RANGE_TEXT[state.settings.range]} · printed ${fmtDate.format(new Date())}`;
    moveThumb();
  }

  /* Slides the selection pill under the active button of a segmented control. */
  function moveThumb(seg) {
    seg = seg || $('#range-filter');
    const thumb = seg.querySelector('.seg-thumb');
    const b = seg.querySelector('button[aria-pressed="true"]');
    if (!thumb || !b || !b.offsetWidth) return;
    thumb.style.width = `${b.offsetWidth}px`;
    thumb.style.height = `${b.offsetHeight}px`;
    thumb.style.transform = `translate(${b.offsetLeft}px, ${b.offsetTop}px)`;
    if (!thumb.classList.contains('ready')) requestAnimationFrame(() => requestAnimationFrame(() => thumb.classList.add('ready')));
  }

  function applyTheme() {
    const t = state.settings.theme;
    if (t === 'auto') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = t;
    const seg = $('#theme-switch');
    if (!seg) return;
    seg.querySelectorAll('button[data-theme-choice]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.themeChoice === t));
    });
    moveThumb(seg);
  }

  function applyEffects() {
    const on = motionOn();
    document.documentElement.dataset.motion = on ? 'on' : 'off';
    const btn = $('#effects-toggle');
    btn.textContent = `Effects: ${on ? 'on' : 'off'}`;
    btn.setAttribute('aria-pressed', String(on));
    btn.setAttribute('aria-label', `Animations and effects ${on ? 'on' : 'off'}. Click to turn ${on ? 'off' : 'on'}.`);
  }

  /* The heart logo beats at the pulse from your most recent reading. */
  function updateHeartbeat() {
    const last = latestOf(state.entries.filter((e) => e.pulse != null));
    const bpm = last ? Math.min(150, Math.max(40, last.pulse)) : 72;
    document.documentElement.style.setProperty('--beat', `${(60 / bpm).toFixed(3)}s`);
    $('.brand').title = last ? `Beating at your latest pulse: ${Math.round(last.pulse)} bpm` : '';
  }

  /* opts: { animate: redraw charts with the draw-in effect, highlight: entry to pop on the charts } */
  function renderAll(opts) {
    const o = opts || {};
    const list = entriesInRange();
    renderUnitLabels();
    renderRangeButtons();
    renderTodayStatus();
    renderTiles(list);
    renderCharts(list, { animate: !!o.animate, delay: o.delay || 0, highlightT: o.highlight ? entryTime(o.highlight) : null });
    renderHistory(list);
    renderCalendar();
    state.flashId = null;
    updateHeartbeat();
  }

  // ---------- Calendar ----------
  const fmtMonthLong = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
  const fmtMonthOnly = new Intl.DateTimeFormat(undefined, { month: 'long' });
  const monthKeyOf = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
  const monthStart = (key) => { const [y, m] = key.split('-').map(Number); return new Date(y, m - 1, 1); };
  const shiftMonth = (key, n) => { const d = monthStart(key); d.setMonth(d.getMonth() + n); return monthKeyOf(d); };
  const daysIn = (key) => { const d = monthStart(key); return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(); };
  const cal = { month: monthKeyOf(new Date()), selected: null };

  /* Readings grouped by date, with each day's average BP level. */
  function dayIndex() {
    const map = new Map();
    for (const e of state.entries) {
      if (!map.has(e.date)) map.set(e.date, { readings: [] });
      map.get(e.date).readings.push(e);
    }
    for (const day of map.values()) {
      const bp = day.readings.filter(hasBP);
      day.bp = bp.length ? summarizeSlot({ readings: bp.slice() }) : null;
      day.lipids = day.readings.some(hasLipids);
    }
    return map;
  }

  /* How many days of the month count so far (the whole month if it's over). */
  function daysSoFar(key) {
    const nowKey = monthKeyOf(new Date());
    if (key < nowKey) return daysIn(key);
    if (key > nowKey) return 0;
    return new Date().getDate();
  }

  function renderCalendar() {
    const grid = $('#cal-grid');
    if (!grid) return;
    const idx = dayIndex();
    const key = cal.month;
    const start = monthStart(key);
    const today = todayYmd();
    const firstLogged = state.entries.length ? state.entries.reduce((m, e) => (e.date < m ? e.date : m), '9999') : null;
    $('#cal-month').textContent = fmtMonthLong.format(start);
    $('#cal-next').disabled = key >= monthKeyOf(new Date());

    grid.textContent = '';
    const head = document.createElement('div');
    head.className = 'cal-row cal-weekdays';
    head.setAttribute('role', 'row');
    for (let i = 0; i < 7; i++) {
      const c = document.createElement('div');
      c.className = 'cal-wd';
      c.setAttribute('role', 'columnheader');
      c.textContent = fmtWeekday.format(new Date(2024, 0, 7 + i) /* 7 Jan 2024 was a Sunday */);
      head.appendChild(c);
    }
    grid.appendChild(head);

    const n = daysIn(key);
    let logged = 0;
    let row = null;
    const lead = start.getDay();
    const cells = Math.ceil((lead + n) / 7) * 7;
    for (let i = 0; i < cells; i++) {
      if (i % 7 === 0) {
        row = document.createElement('div');
        row.className = 'cal-row';
        row.setAttribute('role', 'row');
        grid.appendChild(row);
      }
      const dayNum = i - lead + 1;
      if (dayNum < 1 || dayNum > n) {
        const blank = document.createElement('div');
        blank.className = 'cal-cell cal-blank';
        blank.setAttribute('role', 'gridcell');
        row.appendChild(blank);
        continue;
      }
      const date = `${key}-${pad2(dayNum)}`;
      const info = idx.get(date);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cal-cell';
      btn.setAttribute('role', 'gridcell');
      btn.dataset.date = date;
      const num = document.createElement('span');
      num.className = 'cal-num';
      num.textContent = dayNum;
      btn.appendChild(num);
      const mark = document.createElement('span');
      mark.className = 'cal-mark';
      btn.appendChild(mark);
      let desc;
      if (info) {
        logged++;
        btn.classList.add('logged');
        const r = info.readings.length;
        if (info.bp) {
          btn.dataset.level = info.bp.cls.level;
          mark.appendChild(statusIcon(info.bp.cls.level, 13));
          desc = `${r} reading${r === 1 ? '' : 's'}, average ${info.bp.sys}/${info.bp.dia}, ${info.bp.cls.label}`;
        } else {
          btn.dataset.level = 'chol';
          const dot = document.createElement('span');
          dot.className = 'cal-chol-dot';
          mark.appendChild(dot);
          desc = 'cholesterol only';
        }
        if (r > 1) {
          const cnt = document.createElement('span');
          cnt.className = 'cal-count';
          cnt.textContent = `×${r}`;
          btn.appendChild(cnt);
        }
      } else if (date > today) {
        btn.classList.add('future');
        btn.disabled = true;
        desc = 'upcoming';
      } else if (firstLogged && date >= firstLogged && date < today) {
        btn.classList.add('missed');
        desc = 'not logged';
      } else {
        desc = 'not logged';
      }
      if (date === today) { btn.classList.add('today'); desc += ', today'; }
      if (date === cal.selected) btn.classList.add('selected');
      btn.setAttribute('aria-pressed', String(date === cal.selected));
      btn.setAttribute('aria-label', `${fmtWeekdayDate.format(parseYmd(date))}: ${desc}`);
      row.appendChild(btn);
    }

    const so = daysSoFar(key);
    const month = fmtMonthOnly.format(start);
    $('#cal-summary').textContent = so
      ? `Logged ${logged} of ${so} day${so === 1 ? '' : 's'} in ${month}${so < n ? ' so far' : ''}`
      : `${month} hasn't started yet`;
    renderCalendarLegend();
    renderCalendarDetail(idx);
  }

  function renderCalendarLegend() {
    const el = $('#cal-legend');
    if (el.childElementCount) return;
    LEVELS.forEach((l) => {
      const item = document.createElement('span');
      item.className = 'legend-item';
      item.appendChild(statusIcon(l.level, 13));
      item.appendChild(document.createTextNode(l.label));
      el.appendChild(item);
    });
    const add = (cls, text) => {
      const item = document.createElement('span');
      item.className = 'legend-item';
      const k = document.createElement('span');
      k.className = cls;
      item.appendChild(k);
      item.appendChild(document.createTextNode(text));
      el.appendChild(item);
    };
    add('cal-chol-dot', 'Cholesterol only');
    add('cal-missed-key', 'Missed day');
  }

  function renderCalendarDetail(idx) {
    const box = $('#cal-detail');
    const date = cal.selected;
    box.textContent = '';
    if (!date || !date.startsWith(cal.month)) { box.hidden = true; return; }
    box.hidden = false;
    const info = (idx || dayIndex()).get(date);
    const h = document.createElement('h3');
    h.textContent = fmtWeekdayDate.format(parseYmd(date));
    box.appendChild(h);
    if (!info) {
      const p = document.createElement('p');
      p.className = 'cal-none';
      p.textContent = 'No reading on this day.';
      box.appendChild(p);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn btn-primary btn-sm no-print';
      b.textContent = 'Log a reading for this day';
      b.addEventListener('click', () => {
        if (state.editingId) resetForm();
        $('#f-date').value = date;
        $('.log-card').scrollIntoView({ behavior: motionOn() ? 'smooth' : 'auto', block: 'start' });
        $('#f-sys').focus({ preventScroll: true });
      });
      box.appendChild(b);
      return;
    }
    const ul = document.createElement('ul');
    ul.className = 'cal-readings';
    info.readings.slice().sort(byTimeAsc).forEach((e) => {
      const li = document.createElement('li');
      const t = document.createElement('span');
      t.className = 'cal-time';
      t.textContent = e.time ? fmtTime.format(entryTime(e)) : '—';
      li.appendChild(t);
      const main = document.createElement('span');
      main.className = 'cal-vals';
      const parts = [];
      if (hasBP(e)) parts.push(`${e.sys}/${e.dia} mmHg`);
      if (e.pulse != null) parts.push(`pulse ${e.pulse}`);
      LIPIDS.forEach((l) => { if (e[l.key] != null) parts.push(`${l.label} ${fmtLipid(l.key, e[l.key])}`); });
      main.textContent = parts.join(' · ');
      li.appendChild(main);
      const cls = classifyBP(e.sys, e.dia);
      if (cls) li.appendChild(statusPill(cls));
      if (e.note) {
        const note = document.createElement('span');
        note.className = 'cal-note';
        note.textContent = e.note;
        li.appendChild(note);
      }
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'btn btn-ghost btn-sm no-print cal-edit';
      edit.textContent = 'Edit';
      edit.addEventListener('click', () => startEdit(e.id));
      li.appendChild(edit);
      ul.appendChild(li);
    });
    box.appendChild(ul);
  }

  // ---------- Monthly review ----------
  let reviewKey = null;

  function monthEntries(key) {
    return state.entries.filter((e) => e.date.startsWith(key + '-'));
  }

  function bestStreak(dates) {
    const set = new Set(dates);
    let best = 0;
    for (const d of set) {
      const prev = parseYmd(d); prev.setDate(prev.getDate() - 1);
      if (set.has(ymd(prev))) continue;
      let n = 0;
      const cur = parseYmd(d);
      while (set.has(ymd(cur))) { n++; cur.setDate(cur.getDate() + 1); }
      best = Math.max(best, n);
    }
    return best;
  }

  function reviewStat(label, value, sub, level) {
    const box = document.createElement('div');
    box.className = 'rv-stat';
    if (level) box.dataset.level = level;
    const l = document.createElement('span');
    l.className = 'rv-label';
    l.textContent = label;
    const v = document.createElement('span');
    v.className = 'rv-value';
    v.textContent = value;
    box.append(l, v);
    if (sub) {
      const s = document.createElement('span');
      s.className = 'rv-sub';
      if (sub instanceof Node) s.appendChild(sub); else s.textContent = sub;
      box.appendChild(s);
    }
    return box;
  }

  function renderReview(key) {
    reviewKey = key;
    const start = monthStart(key);
    $('#review-title').textContent = fmtMonthLong.format(start);
    $('#review-next').disabled = key >= monthKeyOf(new Date());
    const out = $('#review-content');
    out.textContent = '';
    const list = monthEntries(key);
    $('#review-csv').disabled = !list.length;
    if (!list.length) {
      const p = document.createElement('p');
      p.className = 'rv-empty';
      p.textContent = `No readings in ${fmtMonthLong.format(start)}.`;
      out.appendChild(p);
      return;
    }

    const dates = [...new Set(list.map((e) => e.date))];
    const so = daysSoFar(key) || daysIn(key);
    const pct = Math.round((dates.length / so) * 100);
    const bp = list.filter(hasBP);
    const grid = document.createElement('div');
    grid.className = 'rv-grid';
    grid.appendChild(reviewStat('Days logged', `${dates.length} / ${so}`, `${pct}% of days · ${list.length} reading${list.length === 1 ? '' : 's'}`));
    grid.appendChild(reviewStat('Longest streak', `${bestStreak(dates)} day${bestStreak(dates) === 1 ? '' : 's'}`, 'in a row'));

    let avgCls = null;
    if (bp.length) {
      const s = Math.round(avg(bp.map((e) => e.sys)));
      const d = Math.round(avg(bp.map((e) => e.dia)));
      avgCls = classifyBP(s, d);
      let change = null;
      const prevBP = monthEntries(shiftMonth(key, -1)).filter(hasBP);
      if (prevBP.length) {
        const ds = s - Math.round(avg(prevBP.map((e) => e.sys)));
        const dd = d - Math.round(avg(prevBP.map((e) => e.dia)));
        const sign = (v) => (v > 0 ? `+${v}` : v < 0 ? `−${-v}` : '±0');
        change = `${sign(ds)} / ${sign(dd)} vs ${fmtMonthOnly.format(monthStart(shiftMonth(key, -1)))}`;
      }
      grid.appendChild(reviewStat('Average BP', `${s}/${d}`, change || statusPill(avgCls), avgCls.level));
      const hi = bp.reduce((a, b) => (b.sys > a.sys || (b.sys === a.sys && b.dia > a.dia) ? b : a));
      const lo = bp.reduce((a, b) => (b.sys < a.sys || (b.sys === a.sys && b.dia < a.dia) ? b : a));
      grid.appendChild(reviewStat('Highest', `${hi.sys}/${hi.dia}`, fmtDateShort.format(parseYmd(hi.date)), classifyBP(hi.sys, hi.dia).level));
      grid.appendChild(reviewStat('Lowest', `${lo.sys}/${lo.dia}`, fmtDateShort.format(parseYmd(lo.date)), classifyBP(lo.sys, lo.dia).level));
      const pulses = list.filter((e) => e.pulse != null).map((e) => e.pulse);
      if (pulses.length) grid.appendChild(reviewStat('Average pulse', `${Math.round(avg(pulses))}`, `/min · ${Math.min(...pulses)}–${Math.max(...pulses)}`));
    }
    out.appendChild(grid);

    if (bp.length) {
      // How the month's readings split across BP levels
      const counts = { good: 0, warning: 0, serious: 0, critical: 0 };
      bp.forEach((e) => { counts[classifyBP(e.sys, e.dia).level]++; });
      const sec = document.createElement('div');
      sec.className = 'rv-levels';
      const h = document.createElement('h3');
      h.textContent = 'Blood pressure readings by level';
      sec.appendChild(h);
      const bar = document.createElement('div');
      bar.className = 'rv-bar';
      bar.setAttribute('aria-hidden', 'true');
      LEVELS.forEach((l) => {
        if (!counts[l.level]) return;
        const seg = document.createElement('span');
        seg.style.flexGrow = counts[l.level];
        seg.style.background = LEVEL_COLOR[l.level];
        bar.appendChild(seg);
      });
      sec.appendChild(bar);
      const leg = document.createElement('div');
      leg.className = 'legend rv-legend';
      LEVELS.forEach((l) => {
        const item = document.createElement('span');
        item.className = 'legend-item';
        item.appendChild(statusIcon(l.level, 13));
        item.appendChild(document.createTextNode(`${l.label}: ${counts[l.level]}`));
        leg.appendChild(item);
      });
      sec.appendChild(leg);
      out.appendChild(sec);

      const crises = bp.filter((e) => classifyBP(e.sys, e.dia).crisis).length;
      const normalPct = Math.round((counts.good / bp.length) * 100);
      const msg = document.createElement('p');
      msg.className = 'rv-msg';
      msg.textContent = crises
        ? `${crises} reading${crises === 1 ? ' was' : 's were'} in the hypertensive crisis range. Please talk to your doctor about these.`
        : normalPct >= 75 ? `Nice month: ${normalPct}% of your readings were Normal.`
        : `${normalPct}% of your readings were Normal. Your average was ${avgCls.label.toLowerCase()}.`;
      out.appendChild(msg);
    }

    const lip = list.filter(hasLipids);
    if (lip.length) {
      const sec = document.createElement('div');
      sec.className = 'rv-lipids';
      const h = document.createElement('h3');
      h.textContent = `Cholesterol (${unitLabel()})`;
      sec.appendChild(h);
      const ul = document.createElement('ul');
      LIPIDS.forEach((l) => {
        const last = latestOf(lip.filter((e) => e[l.key] != null));
        if (!last) return;
        const li = document.createElement('li');
        li.append(`${l.name}: ${fmtLipid(l.key, last[l.key])} `);
        li.appendChild(statusPill(classifyLipid(l.key, last[l.key])));
        ul.appendChild(li);
      });
      sec.appendChild(ul);
      out.appendChild(sec);
    }

    if (dates.length < so) {
      const p = document.createElement('p');
      p.className = 'rv-note';
      const missed = so - dates.length;
      p.textContent = `${missed} day${missed === 1 ? '' : 's'} without a reading. Tap a day on the calendar to see it.`;
      out.appendChild(p);
    }
  }

  function openReview(key) {
    const dlg = $('#review-dialog');
    renderReview(key);
    if (dlg.open) return;
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
    $('#review-close').focus();
    if (motionOn() && monthEntries(key).length) setTimeout(() => fx.confetti && fx.confetti(), 250);
  }

  function closeReview() {
    const dlg = $('#review-dialog');
    if (dlg.open) dlg.close();
    dlg.removeAttribute('open');
  }

  /* The first time the app opens in a new month, show last month's review (once). */
  function maybeAutoReview() {
    const last = shiftMonth(monthKeyOf(new Date()), -1);
    if (state.settings.reviewedMonth && state.settings.reviewedMonth >= last) return;
    if (!monthEntries(last).length) return;
    state.settings.reviewedMonth = last;
    persist();
    setTimeout(() => openReview(last), motionOn() ? 900 : 200);
  }

  function bindCalendar() {
    const go = (n) => { cal.month = shiftMonth(cal.month, n); renderCalendar(); };
    $('#cal-prev').addEventListener('click', () => go(-1));
    $('#cal-next').addEventListener('click', () => go(1));
    $('#cal-today').addEventListener('click', () => { cal.month = monthKeyOf(new Date()); cal.selected = todayYmd(); renderCalendar(); });
    $('#cal-review').addEventListener('click', () => openReview(cal.month));
    $('#cal-grid').addEventListener('click', (ev) => {
      const b = ev.target.closest('.cal-cell[data-date]');
      if (!b || b.disabled) return;
      cal.selected = cal.selected === b.dataset.date ? null : b.dataset.date;
      renderCalendar();
      const again = $(`.cal-cell[data-date="${b.dataset.date}"]`);
      if (again) again.focus({ preventScroll: true });
    });
    const dlg = $('#review-dialog');
    $('#review-close').addEventListener('click', closeReview);
    $('#review-prev').addEventListener('click', () => renderReview(shiftMonth(reviewKey, -1)));
    $('#review-next').addEventListener('click', () => renderReview(shiftMonth(reviewKey, 1)));
    $('#review-csv').addEventListener('click', () => exportCSV(reviewKey));
    dlg.addEventListener('click', (ev) => { if (ev.target === dlg) closeReview(); });
  }

  // ---------- Form ----------
  const form = () => $('#entry-form');
  const fieldIds = ['f-date', 'f-time', 'f-sys', 'f-dia', 'f-pulse', 'f-total', 'f-ldl', 'f-hdl', 'f-trig', 'f-note'];

  function setDefaultsForNew() {
    const now = new Date();
    $('#f-date').value = ymd(now);
    $('#f-time').value = hm(now);
    $('#f-date').max = ymd(now);
  }

  function clearErrors() {
    $('#form-error').textContent = '';
    fieldIds.forEach((id) => $(`#${id}`).removeAttribute('aria-invalid'));
  }

  function fail(id, msg) {
    const input = $(`#${id}`);
    const folded = input.closest('details');
    if (folded && !folded.open) folded.open = true;
    input.setAttribute('aria-invalid', 'true');
    input.classList.remove('shake');
    void input.offsetWidth; // restart the animation
    input.classList.add('shake');
    input.focus();
    $('#form-error').textContent = msg;
    return null;
  }

  function readNumber(id) {
    const input = $(`#${id}`);
    if (input.validity && input.validity.badInput) return { bad: true };
    return { value: toNum(input.value) };
  }

  function readForm() {
    clearErrors();
    const date = $('#f-date').value;
    if (!date || !normDate(date)) return fail('f-date', 'Please choose a date.');
    if (date > todayYmd()) return fail('f-date', "The date can't be in the future.");
    const time = normTime($('#f-time').value);

    const vals = {};
    for (const id of ['f-sys', 'f-dia', 'f-pulse', 'f-total', 'f-ldl', 'f-hdl', 'f-trig']) {
      const r = readNumber(id);
      if (r.bad) return fail(id, 'Please enter a number.');
      vals[id] = r.value;
    }
    const sys = vals['f-sys'], dia = vals['f-dia'], pulse = vals['f-pulse'];

    if ((sys == null) !== (dia == null)) {
      return fail(sys == null ? 'f-sys' : 'f-dia', 'Enter both the SYS and DIA numbers from your monitor.');
    }
    if (sys != null) {
      if (sys < 50 || sys > 300) return fail('f-sys', 'SYS should be between 50 and 300 mmHg. Please check the number.');
      if (dia < 30 || dia > 200) return fail('f-dia', 'DIA should be between 30 and 200 mmHg. Please check the number.');
      if (sys <= dia) return fail('f-sys', 'SYS (top number) should be higher than DIA. Please check the numbers.');
    }
    if (pulse != null && (pulse < 20 || pulse > 250)) return fail('f-pulse', 'PULSE should be between 20 and 250 per minute.');

    const lipids = {};
    const original = state.editingId ? state.entries.find((e) => e.id === state.editingId) : null;
    for (const l of LIPIDS) {
      const v = vals[`f-${l.key}`];
      if (v == null) { lipids[l.key] = null; continue; }
      // When editing, an untouched value keeps its exact stored number (no unit round-trip drift).
      if (original && original[l.key] != null && $(`#f-${l.key}`).value === inputLipid(l.key, original[l.key])) {
        lipids[l.key] = original[l.key];
        continue;
      }
      const mg = fromDisplay(l.key, v);
      if (mg < l.min || mg > l.max) {
        const lo = fmtDisplayValue(toDisplay(l.key, l.min));
        const hi = fmtDisplayValue(toDisplay(l.key, l.max));
        const other = isMmol() ? 'mg/dL' : 'mmol/L';
        return fail(`f-${l.key}`, `${l.name} should be between ${lo} and ${hi} ${unitLabel()}. (Is your number in ${other}? Change Units just above these fields.)`);
      }
      lipids[l.key] = round(mg, 2);
    }
    if (lipids.hdl != null && lipids.total != null && lipids.hdl >= lipids.total) {
      return fail('f-hdl', 'HDL should be lower than total cholesterol. Please check the numbers.');
    }

    if (sys == null && !LIPIDS.some((l) => lipids[l.key] != null)) {
      return fail('f-sys', 'Enter the SYS and DIA numbers from your monitor (or a cholesterol value).');
    }

    return {
      date,
      time,
      sys,
      dia,
      pulse,
      ...lipids,
      note: $('#f-note').value.trim().slice(0, 200),
      irregular: sys != null && $('#f-irregular').checked,
      moved: sys != null && $('#f-moved').checked,
    };
  }

  function resetForm() {
    ['f-sys', 'f-dia', 'f-pulse', 'f-total', 'f-ldl', 'f-hdl', 'f-trig', 'f-note'].forEach((id) => { $(`#${id}`).value = ''; });
    $('#f-irregular').checked = false;
    $('#f-moved').checked = false;
    clearErrors();
    setDefaultsForNew();
    state.editingId = null;
    $('#save-btn').textContent = 'Save reading';
    $('#cancel-edit').hidden = true;
    $('#log-title').textContent = 'Log a reading';
    updatePreview();
  }

  function onSubmit(ev) {
    ev.preventDefault();
    const data = readForm();
    if (!data) return;
    let saved;
    const wasEditing = !!state.editingId;
    const firstToday = !wasEditing && data.date === todayYmd() && !state.entries.some((e) => e.date === data.date);
    if (wasEditing) {
      const i = state.entries.findIndex((e) => e.id === state.editingId);
      if (i === -1) { toast('That reading no longer exists.', true); resetForm(); return; }
      saved = { ...state.entries[i], ...data };
      state.entries[i] = saved;
    } else {
      saved = { id: uid(), ...data };
      state.entries.push(saved);
    }
    if (!persist()) return;
    state.flashId = saved.id;
    resetForm();
    renderAll({ highlight: saved });
    toast(wasEditing ? 'Reading updated' : 'Reading saved');

    const btn = $('#save-btn');
    btn.classList.add('is-saved');
    btn.textContent = wasEditing ? '✓ Updated' : '✓ Saved';
    clearTimeout(saveBtnTimer);
    saveBtnTimer = setTimeout(() => {
      btn.classList.remove('is-saved');
      if (!state.editingId) btn.textContent = 'Save reading';
    }, 1500);

    const cls = classifyBP(saved.sys, saved.dia);
    const banner = $('#crisis-banner');
    if (cls && cls.crisis) {
      // No celebration for a reading that needs attention: show the safety notice instead.
      $('#crisis-title').textContent = `${Math.round(saved.sys)}/${Math.round(saved.dia)} mmHg is in the hypertensive crisis range.`;
      banner.hidden = false;
      banner.classList.remove('alert-in');
      void banner.offsetWidth;
      banner.classList.add('alert-in');
      banner.scrollIntoView({ behavior: motionOn() ? 'smooth' : 'auto', block: 'start' });
      return;
    }
    if (cls) monitorSweep(LEVEL_COLOR[cls.level]);
    const r = btn.getBoundingClientRect();
    fx.burst(r.left + r.width / 2, r.top + r.height / 2, 28);
    if (firstToday) {
      const st = streakInfo();
      if (MILESTONES.includes(st.n)) {
        setTimeout(() => fx.confetti(), 300);
        toast(`🔥 ${st.n}-day streak! Keep it going.`);
      }
    }
  }
  let saveBtnTimer = 0;

  function startEdit(id) {
    const e = state.entries.find((x) => x.id === id);
    if (!e) return;
    state.editingId = id;
    clearErrors();
    $('#f-date').value = e.date;
    $('#f-date').max = todayYmd();
    $('#f-time').value = e.time || '';
    $('#f-sys').value = e.sys != null ? e.sys : '';
    $('#f-dia').value = e.dia != null ? e.dia : '';
    $('#f-pulse').value = e.pulse != null ? e.pulse : '';
    LIPIDS.forEach((l) => { $(`#f-${l.key}`).value = inputLipid(l.key, e[l.key]); });
    if (hasLipids(e)) $('#chol-details').open = true;
    $('#f-irregular').checked = !!e.irregular;
    $('#f-moved').checked = !!e.moved;
    $('#f-note').value = e.note || '';
    $('#save-btn').textContent = 'Update reading';
    $('#cancel-edit').hidden = false;
    $('#log-title').textContent = `Edit reading from ${formatWhen(e, true)}`;
    updatePreview();
    renderHistory(entriesInRange());
    $('.log-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
    $('#f-sys').focus({ preventScroll: true });
  }

  async function deleteEntry(id) {
    const e = state.entries.find((x) => x.id === id);
    if (!e) return;
    const desc = [hasBP(e) ? `BP ${Math.round(e.sys)}/${Math.round(e.dia)}` : null, hasLipids(e) ? 'cholesterol values' : null].filter(Boolean).join(' and ');
    const ok = await confirmDialog({
      title: 'Delete this reading?',
      message: `The reading from ${formatWhen(e, true)}${desc ? ` (${desc})` : ''} will be deleted. This can't be undone.`,
      ok: 'Delete',
    });
    if (!ok) return;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      state.entries = state.entries.filter((x) => x.id !== id);
      if (state.editingId === id) resetForm();
      persist();
      renderAll();
      toast('Reading deleted');
    };
    const row = [...document.querySelectorAll('#history-body tr')].find((tr) => tr.dataset.id === id);
    if (row && motionOn()) {
      row.classList.add('removing');
      row.addEventListener('animationend', finish, { once: true });
      setTimeout(finish, 450);
    } else {
      finish();
    }
  }

  /* A heartbeat trace sweeps across the monitor panel, in the saved reading's level color. */
  function monitorSweep(color) {
    if (!motionOn()) return;
    const mon = $('.monitor');
    const svg = svgEl('svg', { class: 'ecg-sweep', viewBox: '0 0 300 60', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
    svgEl('path', { d: 'M0 32H96l8-14 10 30 11-42 10 34 7-8H300', pathLength: '100' }, svg);
    svg.style.color = color;
    mon.appendChild(svg);
    setTimeout(() => svg.remove(), 1500);
  }

  let lastPreview = '';
  function updatePreview() {
    const el = $('#bp-preview');
    const s = toNum($('#f-sys').value), d = toNum($('#f-dia').value);
    if (s == null || d == null || s < 50 || d < 30 || s <= d || s > 300 || d > 200) {
      el.textContent = '';
      lastPreview = '';
      return;
    }
    const cls = classifyBP(s, d);
    if (cls.label === lastPreview) return;
    lastPreview = cls.label;
    el.textContent = '';
    const pill = statusPill(cls);
    pill.classList.add('pop');
    el.appendChild(pill);
  }

  // ---------- Import / export ----------
  function download(filename, text, type) {
    const blob = new Blob([text], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  function csvCell(v, isText) {
    let s = v == null ? '' : String(v);
    if (isText && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; // keep spreadsheets from treating notes as formulas
    if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
    return s;
  }

  function exportCSV(monthKey) {
    const month = typeof monthKey === 'string' ? monthKey : null;
    const src = month ? monthEntries(month) : state.entries;
    if (!src.length) { toast('Nothing to export yet.'); return; }
    const sfx = isMmol() ? 'mmol_l' : 'mg_dl';
    const header = ['date', 'time', 'systolic_mmhg', 'diastolic_mmhg', 'pulse_bpm', 'bp_category', 'irregular_heartbeat', 'body_movement',
      `total_cholesterol_${sfx}`, `ldl_${sfx}`, `hdl_${sfx}`, `triglycerides_${sfx}`, 'notes'];
    const lines = [header.join(',')];
    src.slice().sort(byTimeAsc).forEach((e) => {
      const cls = classifyBP(e.sys, e.dia);
      const lip = (k) => (e[k] == null ? '' : isMmol() ? toDisplay(k, e[k]).toFixed(2) : String(round(e[k], 1)));
      lines.push([
        e.date, e.time, e.sys, e.dia, e.pulse, cls ? cls.label : '', e.irregular ? 'yes' : '', e.moved ? 'yes' : '',
        lip('total'), lip('ldl'), lip('hdl'), lip('trig'),
      ].map((v) => csvCell(v, false)).concat(csvCell(e.note, true)).join(','));
    });
    const n = src.length;
    download(`heart-health-log-${month || todayYmd()}.csv`, '﻿' + lines.join('\r\n'), 'text/csv;charset=utf-8');
    toast(`Downloaded ${n} reading${n === 1 ? '' : 's'} as CSV`);
  }

  function exportJSON() {
    if (!state.entries.length) { toast('Nothing to back up yet.'); return; }
    const data = { app: 'heart-health-log', version: 1, exported: new Date().toISOString(), units: 'mg/dL', entries: state.entries };
    const n = state.entries.length;
    download(`heart-health-log-backup-${todayYmd()}.json`, JSON.stringify(data, null, 2), 'application/json');
    toast(`Backed up ${n} reading${n === 1 ? '' : 's'}`);
  }

  function parseCSV(text) {
    const rows = [];
    let row = [], field = '', inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inQuotes) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
        } else field += c;
      } else if (c === '"') inQuotes = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); rows.push(row); row = []; field = '';
      } else field += c;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows.filter((r) => r.some((f) => f.trim() !== ''));
  }

  function entriesFromCSV(text) {
    const rows = parseCSV(text.replace(/^﻿/, ''));
    if (rows.length < 2) throw new Error('The CSV file has no readings.');
    const header = rows[0].map((h) => h.trim().toLowerCase());
    const col = {}, mmol = {};
    header.forEach((h, i) => {
      let key = null;
      if (h.startsWith('date')) key = 'date';
      else if (h.startsWith('time')) key = 'time';
      else if (h.startsWith('sys')) key = 'sys';
      else if (h.startsWith('dia')) key = 'dia';
      else if (h.startsWith('pulse') || h.startsWith('heart')) key = 'pulse';
      else if (h.startsWith('total')) key = 'total';
      else if (h.startsWith('ldl')) key = 'ldl';
      else if (h.startsWith('hdl')) key = 'hdl';
      else if (h.startsWith('trig')) key = 'trig';
      else if (h.startsWith('note')) key = 'note';
      else if (h.startsWith('irregular')) key = 'irregular';
      else if (h.startsWith('body') || h.startsWith('movement')) key = 'moved';
      if (key && !(key in col)) { col[key] = i; mmol[key] = h.includes('mmol'); }
    });
    if (!('date' in col)) throw new Error('The CSV file needs a "date" column.');
    let skipped = 0;
    const out = [];
    rows.slice(1).forEach((r) => {
      const cell = (k) => (k in col ? (r[col[k]] || '').trim() : '');
      const raw = { date: cell('date'), time: cell('time'), sys: cell('sys'), dia: cell('dia'), pulse: cell('pulse'), irregular: cell('irregular'), moved: cell('moved') };
      LIPIDS.forEach((l) => {
        const v = toNum(cell(l.key));
        raw[l.key] = v == null ? null : round(mmol[l.key] ? v * l.factor : v, 2);
      });
      let note = cell('note');
      if (/^'[=+\-@]/.test(note)) note = note.slice(1);
      raw.note = note;
      const e = sanitizeEntry(raw);
      if (e) out.push(e); else skipped++;
    });
    return { entries: out, skipped };
  }

  /* Identifies the same reading across imports. Values are compared to the nearest whole unit
     so a CSV exported in mmol/L (2 decimals) still matches the exact mg/dL backup. */
  function signature(e) {
    const r = (v) => (v == null ? '' : Math.round(v));
    return [e.date, e.time, r(e.sys), r(e.dia), r(e.pulse), r(e.total), r(e.ldl), r(e.hdl), r(e.trig)].join('|');
  }

  function mergeEntries(incoming) {
    const ids = new Set(state.entries.map((e) => e.id));
    const sigs = new Set(state.entries.map(signature));
    let added = 0, dup = 0;
    incoming.forEach((e) => {
      const sig = signature(e);
      if (ids.has(e.id) || sigs.has(sig)) { dup++; return; }
      state.entries.push(e);
      ids.add(e.id);
      sigs.add(sig);
      added++;
    });
    return { added, dup };
  }

  function onImportFile(ev) {
    const file = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) { toast('That file is too large to import.', true); return; }
    const reader = new FileReader();
    reader.onerror = () => toast('Could not read that file.', true);
    reader.onload = () => {
      try {
        const text = String(reader.result || '');
        let incoming, skipped = 0;
        const trimmed = text.replace(/^﻿/, '').trim();
        if (/\.json$/i.test(file.name) || trimmed.startsWith('{') || trimmed.startsWith('[')) {
          const data = JSON.parse(trimmed);
          const arr = Array.isArray(data) ? data : data && Array.isArray(data.entries) ? data.entries : null;
          if (!arr) throw new Error("That JSON file isn't a Heart Health Log backup.");
          incoming = arr.map(sanitizeEntry);
          skipped = incoming.filter((e) => !e).length;
          incoming = incoming.filter(Boolean);
        } else {
          const res = entriesFromCSV(text);
          incoming = res.entries;
          skipped = res.skipped;
        }
        const { added, dup } = mergeEntries(incoming);
        if (added) persist();
        renderAll({ animate: added > 0 });
        const parts = [`Imported ${added} reading${added === 1 ? '' : 's'}`];
        if (dup) parts.push(`${dup} already here`);
        if (skipped) parts.push(`${skipped} row${skipped === 1 ? '' : 's'} skipped (dates must be YYYY-MM-DD)`);
        toast(parts.join(' · '), added === 0 && skipped > 0);
      } catch (err) {
        console.error(err);
        toast(err && err.message ? err.message : 'Could not import that file.', true);
      }
    };
    reader.readAsText(file);
  }

  async function eraseAll() {
    if (!state.entries.length) { toast('There is no data to erase.'); return; }
    const n = state.entries.length;
    const ok = await confirmDialog({
      title: n === 1 ? 'Erase your 1 reading?' : `Erase all ${n} readings?`,
      message: `Every reading will be deleted from this browser. This can't be undone.\n\nTip: click "Back up" first to keep a copy.`,
      ok: 'Erase all',
    });
    if (!ok) return;
    state.entries = [];
    persist();
    resetForm();
    renderAll();
    toast('All readings erased');
  }

  /* In-page confirmation dialog. */
  function confirmDialog({ title, message, ok }) {
    return new Promise((resolve) => {
      const dlg = $('#confirm-dialog');
      const okBtn = $('#confirm-ok');
      const cancelBtn = $('#confirm-cancel');
      $('#confirm-title').textContent = title;
      $('#confirm-message').textContent = message;
      okBtn.textContent = ok;
      const previous = document.activeElement;
      const finish = (value) => {
        okBtn.removeEventListener('click', onOk);
        cancelBtn.removeEventListener('click', onCancel);
        dlg.removeEventListener('cancel', onEsc);
        dlg.removeEventListener('click', onBackdrop);
        if (dlg.open) dlg.close();
        dlg.removeAttribute('open');
        if (previous && previous.focus) previous.focus({ preventScroll: true });
        resolve(value);
      };
      const onOk = () => finish(true);
      const onCancel = () => finish(false);
      const onEsc = (ev) => { ev.preventDefault(); finish(false); };
      const onBackdrop = (ev) => { if (ev.target === dlg) finish(false); };
      okBtn.addEventListener('click', onOk);
      cancelBtn.addEventListener('click', onCancel);
      dlg.addEventListener('cancel', onEsc);
      dlg.addEventListener('click', onBackdrop);
      if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
      cancelBtn.focus();
    });
  }

  // ---------- Events ----------
  function bind() {
    bindCalendar();
    form().addEventListener('submit', onSubmit);
    $('#cancel-edit').addEventListener('click', () => { resetForm(); renderHistory(entriesInRange()); });
    ['f-sys', 'f-dia'].forEach((id) => $(`#${id}`).addEventListener('input', updatePreview));
    // LCD digits glow briefly as you type
    document.querySelectorAll('.lcd-input').forEach((inp) => inp.addEventListener('input', () => {
      if (!motionOn()) return;
      inp.classList.remove('lcd-flash');
      void inp.offsetWidth;
      inp.classList.add('lcd-flash');
    }));
    fieldIds.forEach((id) => $(`#${id}`).addEventListener('input', (ev) => ev.target.removeAttribute('aria-invalid')));

    $('#unit-select').addEventListener('change', (ev) => {
      const next = ev.target.value === 'mmol' ? 'mmol' : 'mgdl';
      if (next === state.settings.unit) return;
      // Convert anything already typed into the cholesterol fields to the new unit.
      const typed = {};
      LIPIDS.forEach((l) => {
        const v = toNum($(`#f-${l.key}`).value);
        typed[l.key] = v == null ? null : fromDisplay(l.key, v);
      });
      state.settings.unit = next;
      LIPIDS.forEach((l) => { if (typed[l.key] != null) $(`#f-${l.key}`).value = inputLipid(l.key, typed[l.key]); });
      persist();
      renderAll({ animate: true });
    });

    const themeSwitch = $('#theme-switch');
    if (themeSwitch) themeSwitch.addEventListener('click', (ev) => {
      const b = ev.target.closest('button[data-theme-choice]');
      if (!b || b.dataset.themeChoice === state.settings.theme) return;
      state.settings.theme = b.dataset.themeChoice;
      persist();
      if (!document.startViewTransition || !motionOn()) { applyTheme(); return; }
      // Circular reveal of the new theme, growing out of the button.
      const r = b.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const radius = Math.hypot(Math.max(cx, innerWidth - cx), Math.max(cy, innerHeight - cy));
      const vt = document.startViewTransition(() => applyTheme());
      vt.ready.then(() => {
        document.documentElement.animate(
          { clipPath: [`circle(0px at ${cx}px ${cy}px)`, `circle(${radius}px at ${cx}px ${cy}px)`] },
          { duration: 650, easing: 'cubic-bezier(.4,0,.2,1)', pseudoElement: '::view-transition-new(root)' },
        );
      }).catch(() => {});
    });

    $('#effects-toggle').addEventListener('click', () => {
      state.settings.effects = !state.settings.effects;
      applyEffects();
      persist();
      renderAll({ animate: true });
      toast(motionOn() ? 'Animations and effects on' : 'Animations and effects off');
    });

    $('#range-filter').addEventListener('click', (ev) => {
      const b = ev.target.closest('button[data-range]');
      if (!b || b.dataset.range === state.settings.range) return;
      state.settings.range = b.dataset.range;
      persist();
      renderAll({ animate: true });
    });

    document.addEventListener('pointerdown', ripple);

    const header = $('.app-header');
    const onScroll = () => header.classList.toggle('scrolled', window.scrollY > 4);
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();

    $('#crisis-dismiss').addEventListener('click', () => { $('#crisis-banner').hidden = true; });
    $('#chol-details').addEventListener('toggle', (ev) => {
      if (state.settings.cholOpen === ev.currentTarget.open) return;
      state.settings.cholOpen = ev.currentTarget.open;
      persist();
    });
    $('#export-csv').addEventListener('click', exportCSV);
    $('#export-json').addEventListener('click', exportJSON);
    $('#import-btn').addEventListener('click', () => $('#import-file').click());
    $('#import-file').addEventListener('change', onImportFile);
    $('#print-btn').addEventListener('click', () => window.print());
    $('#erase-all').addEventListener('click', eraseAll);

    // Redraw charts when their width changes.
    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        charts.forEach((info, host) => {
          if (!host.clientWidth) return; // hidden
          if (Math.max(280, Math.floor(host.clientWidth)) !== info.width) (info.draw || drawChart)(host, info.cfg);
        });
      });
    });
    ro.observe($('#daily-chart'));
    ro.observe($('#pulse-chart'));
    ro.observe($('#chol-chart'));
    new ResizeObserver(() => moveThumb()).observe($('#range-filter'));
    if (themeSwitch) new ResizeObserver(() => moveThumb(themeSwitch)).observe(themeSwitch);

    // If the app stays open past midnight, roll "today" forward.
    let lastDay = todayYmd();
    const refreshDay = () => {
      if (todayYmd() === lastDay) return;
      const formUntouched = !state.editingId && $('#f-date').value === lastDay &&
        ['f-sys', 'f-dia', 'f-total', 'f-ldl', 'f-hdl', 'f-trig'].every((id) => !$(`#${id}`).value);
      lastDay = todayYmd();
      $('#f-date').max = lastDay;
      if (formUntouched) setDefaultsForNew();
      renderAll();
      maybeAutoReview();
    };
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshDay(); });
    setInterval(refreshDay, 60000);

    // Keep other open tabs of the app in sync.
    window.addEventListener('storage', (ev) => {
      if (ev.key !== STORAGE_KEY) return;
      state.entries = [];
      load();
      applyTheme();
      applyEffects();
      renderAll();
    });
  }

  // ---------- Start ----------
  load();
  $('#chol-details').open = !!state.settings.cholOpen;
  applyTheme();
  applyEffects();
  setDefaultsForNew();
  bind();
  if (motionOn()) {
    // staggered entrance on first load
    document.documentElement.classList.add('entering');
    [...document.querySelectorAll('main > *')].forEach((el, i) => el.style.setProperty('--i', i));
    setTimeout(() => document.documentElement.classList.remove('entering'), 1600);
  }
  renderAll({ animate: true, delay: motionOn() ? 350 : 0 });
  maybeAutoReview();
})();
