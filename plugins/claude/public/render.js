// Draws the Claude Code status screens. Shared by the page (previews) and the server (engine.js).
//  Screen 1: overall state (the most urgent across sessions) with an animated Claude spark, and what that
//            session is running, asking you, or waiting for you to approve
//  Screen 2: session (5-hour) usage, or the latest context fill on plans with no 5-hour window
//  Screen 3: weekly (7-day) usage     Screen 4: your sessions, those waiting on you first
//  Screen 5: today's totals (agent time, tasks, subagents, tool calls, sessions)
// Needs a global makeCanvas(w, h).

// `flash` marks states where Claude is waiting on an answer from you; only those pulse.
const CL_STATES = {
  permission: { label: 'APPROVE?', short: 'Needs OK', color: '#ffb020', rank: 5, flash: true },
  question:   { label: 'QUESTION', short: 'Asked you', color: '#5cb8ff', rank: 4, flash: true },
  error:      { label: 'ERROR',    short: 'Error',    color: '#ff453a', rank: 3 },
  done:       { label: 'YOUR TURN', short: 'Your turn', color: '#30d158', rank: 2 },
  working:    { label: 'WORKING',  short: 'Working',  color: '#d97757', rank: 1 },
  idle:       { label: 'IDLE',     short: 'Idle',     color: '#8e8e93', rank: 0 },
};
const CL_FRAMES = 8, CL_SPEED = 120;

// ---------- drawing helpers ----------
function clText(c, s, x, y, size, color, weight = 700, align = 'center', maxW = 120) {
  c.font = `${weight} ${size}px system-ui, "Segoe UI", sans-serif`;
  while (size > 8 && c.measureText(s).width > maxW) { size--; c.font = `${weight} ${size}px system-ui, "Segoe UI", sans-serif`; }
  c.fillStyle = color; c.textAlign = align; c.textBaseline = 'alphabetic';
  c.fillText(s, x, y);
}
function clSpark(c, x, y, r, color, rot = 0) {
  // Claude's starburst: rounded rays around a centre.
  c.save(); c.translate(x, y); c.rotate(rot);
  c.strokeStyle = color; c.lineCap = 'round';
  for (let i = 0; i < 12; i++) {
    const a = i * Math.PI / 6, len = i % 2 ? r * 0.72 : r;
    c.lineWidth = r * (i % 2 ? 0.16 : 0.2);
    c.beginPath(); c.moveTo(Math.cos(a) * r * 0.18, Math.sin(a) * r * 0.18); c.lineTo(Math.cos(a) * len, Math.sin(a) * len); c.stroke();
  }
  c.restore();
}
// Cut text to maxW with an ellipsis (no shrinking, unlike clText).
function clFit(c, s, font, maxW) {
  c.font = font;
  if (c.measureText(s).width <= maxW) return s;
  while (s.length > 1 && c.measureText(s + '…').width > maxW) s = s.slice(0, -1);
  return s.trimEnd() + '…';
}
// Minutes-resolution durations, so the screens change at most once a minute: "<1m", "12m", "1h 05m".
function clDur(ms) {
  const m = Math.floor(Math.max(0, ms) / 60000);
  if (m < 1) return '<1m';
  return m < 60 ? m + 'm' : Math.floor(m / 60) + 'h ' + String(m % 60).padStart(2, '0') + 'm';
}
const toolText = t => !t ? '' : t.detail ? `${t.name}: ${t.detail}` : t.name;
// What a session's timer shows: the running task's time, or how long the last one took.
const taskTime = (s, now) => s.state === 'working' && s.taskStart ? clDur(now - s.taskStart) : s.took ? clDur(s.took) : '';
// How long a session's agent has worked in all: finished tasks plus the one running now.
const totalWork = (s, now) => (s.workMs || 0) + (s.state === 'working' && s.taskStart ? now - s.taskStart : 0);
// What a waiting session wants from you: its question (with how many answers it offers) or the action to approve.
const askText = s => !s.ask ? '' : s.ask.text + (s.ask.options?.length ? ` (${s.ask.options.length} options)` : '');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
function clBg(c, color = '#0d0d0f') { c.fillStyle = color; c.fillRect(0, 0, 128, 128); }
const clCanvas = draw => { const cv = makeCanvas(128, 128); draw(cv.getContext('2d')); return cv; };

function resetText(epoch) {
  if (!epoch) return '';
  const mins = Math.max(0, Math.round((epoch * 1000 - Date.now()) / 60000));
  if (mins < 60) return `resets in ${mins}m`;
  if (mins < 24 * 60) { const h = Math.floor(mins / 60), m = Math.floor((mins % 60) / 10) * 10; return `resets in ${h}h${m ? ' ' + m + 'm' : ''}`; }
  const d = new Date(epoch * 1000);
  return 'resets ' + d.toLocaleDateString(undefined, { weekday: 'short' }) + ' ' + d.toLocaleTimeString(undefined, { hour: 'numeric' }).replace(' ', '').toLowerCase();
}

const FONT = (weight, size) => `${weight} ${size}px system-ui, "Segoe UI", sans-serif`;
const slCtx = makeCanvas(1, 1).getContext('2d');

// Break text into lines that fit maxW, splitting over-long words mid-word; ellipsis on the last line.
function wrapLines(text, maxW, maxLines, font) {
  slCtx.font = font;
  const fits = s => slCtx.measureText(s).width <= maxW;
  const words = text.split(/(?<=[\s\-_/])/).map(w => w.replace(/\s+$/, ' '));
  const lines = [];
  let cur = '';
  for (let w of words) {
    if (fits(cur + w)) { cur += w; continue; }
    if (cur.trim()) { lines.push(cur.trim()); cur = ''; }
    while (!fits(w)) {  // word longer than a whole line: split it by characters
      let n = w.length;
      while (n > 1 && !fits(w.slice(0, n))) n--;
      lines.push(w.slice(0, n)); w = w.slice(n);
    }
    cur = w;
  }
  if (cur.trim()) lines.push(cur.trim());
  if (lines.length > maxLines) {
    let last = lines[maxLines - 1] + '…';
    while (last.length > 1 && !fits(last)) last = last.slice(0, -2) + '…';
    lines.length = maxLines; lines[maxLines - 1] = last;
  }
  return lines;
}

// ---------- screens ----------
function overall(sessions) {
  return sessions.reduce((best, s) => (CL_STATES[s.state]?.rank ?? 0) > (CL_STATES[best?.state]?.rank ?? -1) ? s : best, null);
}
function screenState(d) {
  const top = overall(d.sessions), st = CL_STATES[top?.state || 'idle'];
  const count = d.sessions.filter(s => s.state === top?.state).length;
  const sub = !top ? 'no sessions' : count > 1 ? `${count} sessions` : top.name;
  // One session in the top state: also what it's running, asking or waiting to have approved, and its task time.
  const one = top && count === 1;
  const ask = one && st.flash ? askText(top) : '';
  const tool = one && top.state === 'working' ? toolText(top.tool) : '';
  const time = one && !st.flash ? taskTime(top, d.now) : '';
  const timeLine = !time ? '' : top.state === 'working' ? time : 'took ' + time;
  const textFont = FONT(600, 11);
  const askLines = ask ? wrapLines(ask, 118, 3, textFont) : [];
  const key = `state|${top?.state}|${sub}|${tool}|${timeLine}|${ask}`;
  const animated = st.flash || top?.state === 'working';
  const frames = Array.from({ length: animated ? CL_FRAMES : 1 }, (_, f) => clCanvas(c => {
    const t = f / CL_FRAMES, pulse = 0.92 + 0.08 * Math.sin(t * Math.PI * 2);
    clBg(c);
    if (st.flash) {  // pulsing ring: Claude is waiting on an answer from you
      c.strokeStyle = st.color; c.globalAlpha = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * Math.PI * 2));
      c.lineWidth = 6; c.strokeRect(3, 3, 122, 122); c.globalAlpha = 1;
    }
    const rot = top?.state === 'working' ? t * Math.PI / 3 : 0;
    const color = top?.state === 'idle' || !top ? '#6e6e73' : '#d97757';
    if (askLines.length) {  // the question or the action, as much of it as fits in three lines
      clSpark(c, 64, 24, 15 * pulse, color);
      clText(c, st.label, 64, 57, 19, st.color, 800);
      clText(c, sub, 64, 72, 10, '#b8b8bd', 500);
      c.font = textFont; c.fillStyle = '#f2f2f5'; c.textAlign = 'center'; c.textBaseline = 'alphabetic';
      askLines.forEach((l, i) => c.fillText(l, 64, 92 + i * 13));
      return;
    }
    if (!tool && !timeLine) {  // nothing extra: the original roomy layout
      clSpark(c, 64, 48, st.flash ? 26 * pulse : 26, color, rot);
      clText(c, st.label, 64, 98, 22, st.color, 800);
      clText(c, sub, 64, 117, 12, '#b8b8bd', 500);
      return;
    }
    clSpark(c, 64, 28, 18, color, rot);
    clText(c, st.label, 64, 66, 20, st.color, 800);
    clText(c, sub, 64, 82, 11, '#b8b8bd', 500);
    if (tool) clText(c, clFit(c, tool, textFont, 120), 64, 100, 11, '#f2f2f5', 600);
    if (timeLine) clText(c, timeLine, 64, tool ? 120 : 104, tool ? 13 : 12, tool ? st.color : '#9a9aa0', 700);
  }));
  return { key, frames };
}

// A gauge: title, a 0-100 arc and a line under it.
function screenGauge(title, used, bottom) {
  used = used == null ? null : Math.round(used);
  const key = `gauge|${title}|${used}|${bottom}`;
  const color = used == null ? '#6e6e73' : used >= 80 ? '#ff453a' : used >= 50 ? '#ffb020' : '#30d158';
  const frame = clCanvas(c => {
    clBg(c);
    clText(c, title, 64, 16, 12, '#b8b8bd', 700);
    const cx = 64, cy = 64, rr = 36, a0 = Math.PI * 0.75, sweep = Math.PI * 1.5;
    c.lineCap = 'round'; c.lineWidth = 10;
    c.strokeStyle = '#2a2a2e'; c.beginPath(); c.arc(cx, cy, rr, a0, a0 + sweep); c.stroke();
    if (used != null) { c.strokeStyle = color; c.beginPath(); c.arc(cx, cy, rr, a0, a0 + sweep * Math.min(1, used / 100)); c.stroke(); }
    clText(c, used == null ? '—' : used + '%', 64, 74, 26, '#fff', 800, 'center', 60);
    clText(c, clFit(c, bottom, FONT(500, 11), 120), 64, 120, 11, '#9a9aa0', 500);
  });
  return { key, frames: [frame] };
}
const screenUsage = (win, title) => screenGauge(title, win ? win.used : null, win ? resetText(win.resets_at) : 'no data yet');
// Plans without a 5-hour window: the context fill of the session that reported last.
function screenContext(d) {
  const s = d.sessions.filter(s => typeof s.context?.percent === 'number').sort((a, b) => b.context.at - a.context.at)[0];
  return screenGauge('CONTEXT', s ? s.context.percent : null, s ? s.name : 'no data yet');
}

// Session list (screen 4): a coloured dot, the name, the state with the session's total work time on the
// right (Σ), and one more line: the tool, the question, the action to approve, or its counts.
const SL = { nameFont: FONT(700, 11), stateFont: FONT(600, 10), detailFont: FONT(500, 10),
             nameLine: 12, stateH: 11, detailH: 11, gap: 3, left: 16, right: 124, top: 4 };
SL.width = SL.right - SL.left;
SL.h = SL.nameLine + SL.stateH + SL.detailH + SL.gap;

function listEntry(s, now) {
  // The running task's time only; a finished one would read as "last active" beside the total.
  const st = CL_STATES[s.state] || CL_STATES.idle, time = s.state === 'working' ? taskTime(s, now) : '';
  const work = totalWork(s, now), total = work > 0 ? 'Σ ' + clDur(work) : '';
  slCtx.font = SL.stateFont;
  const totalW = total ? slCtx.measureText(total).width + 6 : 0;
  const counts = [s.tasks && plural(s.tasks, 'task'), s.agents && plural(s.agents, 'agent'), s.tools && plural(s.tools, 'tool')].filter(Boolean).join(' · ');
  const detail = st.flash ? askText(s) : s.state === 'working' ? toolText(s.tool) : counts;
  return { s, st, total, name: clFit(slCtx, s.name, SL.nameFont, SL.width),
           stateLine: clFit(slCtx, st.short + (time ? ' · ' + time : ''), SL.stateFont, SL.width - totalW),
           detail: detail ? clFit(slCtx, detail, SL.detailFont, SL.width) : '', detailColor: st.flash ? st.color : '#9a9aa0' };
}

// Screen 4: the sessions waiting on you first, then the most recently active; the rest become "+N more".
function screenSessions(d) {
  const waiting = s => CL_STATES[s.state]?.flash ? 1 : 0;
  const sorted = [...d.sessions].sort((a, b) => (waiting(b) - waiting(a)) || b.updated - a.updated);
  const fits = Math.floor((126 - SL.top) / SL.h);
  const shown = sorted.length > fits ? fits - 1 : sorted.length;  // keep room for "+N more"
  const entries = sorted.slice(0, shown).map(s => listEntry(s, d.now));
  const more = sorted.length - entries.length;
  const key = 'list|' + more + '|' + entries.map(e => [e.name, e.s.state, e.stateLine, e.total, e.detail].join(':')).join(',');
  const frame = clCanvas(c => {
    clBg(c);
    if (!entries.length) { clText(c, 'SESSIONS', 64, 16, 12, '#b8b8bd'); clText(c, 'none yet', 64, 70, 13, '#6e6e73', 500); return; }
    c.textBaseline = 'top';
    entries.forEach((e, i) => {
      const y = SL.top + i * SL.h;
      c.fillStyle = e.st.color; c.beginPath(); c.arc(8, y + 6, 4, 0, Math.PI * 2); c.fill();
      c.textAlign = 'left';
      c.font = SL.nameFont; c.fillStyle = '#f2f2f5'; c.fillText(e.name, SL.left, y);
      c.font = SL.stateFont; c.fillStyle = e.st.color; c.fillText(e.stateLine, SL.left, y + SL.nameLine);
      if (e.total) { c.textAlign = 'right'; c.fillStyle = '#c8c8cd'; c.fillText(e.total, SL.right, y + SL.nameLine); c.textAlign = 'left'; }
      if (e.detail) { c.font = SL.detailFont; c.fillStyle = e.detailColor; c.fillText(e.detail, SL.left, y + SL.nameLine + SL.stateH); }
    });
    if (more > 0) clText(c, `+${more} more`, 124, 124, 10, '#9a9aa0', 600, 'right');
  });
  return { key, frames: [frame] };
}

// Screen 5: today's totals across every session (since midnight, or since the controller started).
function screenToday(d) {
  const t = d.today || {};
  const running = d.sessions.reduce((sum, s) => sum + (s.state === 'working' && s.taskStart ? d.now - s.taskStart : 0), 0);
  const rows = [['tasks', t.tasks || 0], ['subagents', t.agents || 0], ['tool calls', t.tools || 0], ['sessions', t.sessions || 0]];
  const work = clDur((t.workMs || 0) + running);
  const key = 'today|' + work + '|' + rows.map(r => r[1]).join(',');
  const frame = clCanvas(c => {
    clBg(c);
    clText(c, 'TODAY', 64, 15, 12, '#b8b8bd', 700);
    clText(c, work, 64, 42, 24, '#d97757', 800);
    clText(c, 'agent time', 64, 55, 10, '#9a9aa0', 500);
    rows.forEach(([label, n], i) => {
      const y = 76 + i * 14;
      clText(c, label, 10, y, 11, '#b8b8bd', 500, 'left');
      clText(c, String(n), 118, y, 12, '#f2f2f5', 700, 'right');
    });
  });
  return { key, frames: [frame] };
}

// [{ key, frames }] for screens 1-5.
function renderClaude(d) {
  d = { ...d, now: d.now || Date.now() };
  return [screenState(d), d.usage?.five_hour ? screenUsage(d.usage.five_hour, 'SESSION') : screenContext(d),
          screenUsage(d.usage?.seven_day, 'WEEK'), screenSessions(d), screenToday(d)];
}

if (typeof module === 'object') module.exports = { CL_STATES, CL_SPEED, renderClaude, resetText };
