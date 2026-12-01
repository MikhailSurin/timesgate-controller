// Claude Code status: Claude Code hooks POST their event JSON to /api/claude/hook, and
// the timesgate-usage mod (or claude-statusline.js) POSTs the session/weekly rate limits and each
// session's context fill to /api/claude/usage. Only the fields needed for the display are kept, in
// memory only: never prompts or replies, except the question a session is waiting on you to answer.
// Also turns the edge light rainbow when a session needs you.
const { renderClaude, CL_SPEED } = require('./public/render.js');

module.exports = tg => {
  const claude = { sessions: {}, usage: null, seq: 0, today: null };
  const SESSION_MAX_AGE = 12 * 3600 * 1000;
  const opts = tg.settings;  // { rainbow }
  delete opts.beep;   // (the Times Gate has no buzzer)

  // Today's totals across sessions; they start over at local midnight (and when the controller restarts).
  function today() {
    const date = new Date().toDateString();
    if (claude.today?.date !== date) claude.today = { date, workMs: 0, tasks: 0, tools: 0, agents: 0, sessions: {} };
    return claude.today;
  }

  // The last line of Claude's reply when it's a question (ignoring trailing markdown/emoji), else ''.
  function closingQuestion(text) {
    if (typeof text !== 'string') return '';
    const lines = text.trim().split('\n').map(l => l.trim()).filter(Boolean);
    const last = (lines.pop() || '').replace(/[*_`)\]\s\p{Extended_Pictographic}]+$/u, '');
    return last.endsWith('?') ? last.replace(/^[#>*\-\s]+/, '').replace(/[*_`]/g, '').slice(0, 200) : '';
  }

  function alert() {
    if (opts.rainbow) tg.device.edgeRainbow(2 * 60 * 1000);
  }

  // A short, screen-safe label for the tool being run: never a full command line (it can hold secrets),
  // only Claude's own description of a command, a file name, a search pattern or a host.
  function toolLabel(ev) {
    const n = String(ev.tool_name || ''), i = ev.tool_input || {};
    const base = p => String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';
    let name = n, detail = '';
    if (n.startsWith('mcp__')) { const parts = n.split('__'); name = parts.slice(2).join('__') || parts[1]; }
    switch (n) {
      case 'Bash': case 'PowerShell': detail = i.description || String(i.command || '').trim().split(/\s+/)[0]; break;
      case 'Read': case 'Edit': case 'Write': case 'MultiEdit': case 'NotebookEdit': detail = base(i.file_path || i.notebook_path); break;
      case 'Grep': case 'Glob': detail = i.pattern; break;
      case 'WebFetch': try { detail = new URL(i.url).hostname; } catch {} break;
      case 'Agent': case 'Task': detail = i.description; break;
      case 'Skill': detail = i.skill; break;
    }
    return { name: name.slice(0, 40), detail: String(detail || '').replace(/\s+/g, ' ').slice(0, 80) };
  }
  const toolText = t => t.detail ? `${t.name}: ${t.detail}` : t.name;

  function hookEvent(ev) {
    const id = ev.session_id;
    if (!id) return;
    if (ev.hook_event_name === 'SessionEnd') { delete claude.sessions[id]; claude.seq++; tg.update(); return; }
    const s = claude.sessions[id] || (claude.sessions[id] = { id, state: 'idle', workMs: 0, tasks: 0, tools: 0, agents: 0 });
    if (ev.cwd) s.cwd = ev.cwd;
    if (ev.session_title) s.title = ev.session_title;
    const prev = s.state, now = Date.now(), day = today();
    // The current task runs from your prompt to the end of Claude's turn (taskStart); `took` is how long the
    // last one ran, and every finished task adds to the session's and today's work time.
    const finish = () => {
      if (s.taskStart) { s.took = now - s.taskStart; s.workMs += s.took; day.workMs += s.took; }
      s.taskStart = null; s.tool = null;
    };
    switch (ev.hook_event_name) {
      case 'SessionStart': s.state = 'idle'; break;
      case 'UserPromptSubmit':
        s.state = 'working'; s.taskStart = now; s.took = null; s.tool = null;
        s.tasks++; day.tasks++; day.sessions[id] = true;
        break;
      case 'PostToolUse': s.state = 'working'; break;
      // Claude asking a multiple-choice question or for plan approval; any other tool is the one now running.
      case 'PreToolUse':
        if (ev.tool_name === 'AskUserQuestion') {
          const q = (ev.tool_input?.questions || [])[0] || {};
          s.state = 'question';
          s.ask = { text: String(q.question || 'Question').slice(0, 200), options: (q.options || []).map(o => String(o.label || '')) };
        } else if (ev.tool_name === 'ExitPlanMode') { s.state = 'question'; s.ask = { text: 'Approve the plan' }; }
        else { s.state = 'working'; s.tool = toolLabel(ev); s.tools++; day.tools++; }
        break;
      // A permission dialog: what it asks to run, labelled like the tool line.
      case 'PermissionRequest': s.state = 'permission'; s.ask = { text: toolText(toolLabel(ev)) }; break;
      case 'SubagentStart': s.agents++; day.agents++; break;
      // Finished its turn — your move. If the reply ends by asking something, it's waiting on an answer.
      case 'Stop': {
        const q = closingQuestion(ev.last_assistant_message);
        s.state = q ? 'question' : 'done';
        if (q) s.ask = { text: q };
        finish();
        break;
      }
      case 'StopFailure': s.state = 'error'; finish(); break;
      case 'Notification': {
        const t = ev.notification_type;
        if (t === 'permission_prompt') { s.state = 'permission'; if (prev !== 'permission' || !s.ask) s.ask = { text: String(ev.message || '').slice(0, 200) }; }
        else if (t === 'agent_needs_input' || t === 'elicitation_dialog' || t === 'elicitation_url_dialog') {
          s.state = 'question'; s.ask = { text: String(ev.message || 'Needs your input').slice(0, 200) };
        }
        // idle_prompt is just "still waiting" — it doesn't change what Claude is waiting for.
        break;
      }
    }
    if (s.state !== 'question' && s.state !== 'permission') s.ask = null;
    // Working on a task the controller didn't see start (it was restarted mid-task): count from now.
    if (s.state === 'working' && !s.taskStart) s.taskStart = now;
    s.updated = now;
    if (s.state !== prev) s.since = s.updated;
    claude.seq++;
    if (s.state !== prev && (s.state === 'question' || s.state === 'permission')) alert();
    tg.update();
  }

  function status() {
    const now = Date.now();
    for (const [id, s] of Object.entries(claude.sessions)) if (now - s.updated > SESSION_MAX_AGE) delete claude.sessions[id];
    const sessions = Object.values(claude.sessions).sort((a, b) => b.updated - a.updated)
      .map(({ id, state, cwd, title, since, updated, tool, taskStart, took, ask, context, workMs, tasks, tools, agents }) => ({
        id: id.slice(0, 8), state, since, updated, tool: tool || null, taskStart: taskStart || null, took: took || null,
        ask: ask || null, context: context || null, workMs: workMs || 0, tasks: tasks || 0, tools: tools || 0, agents: agents || 0,
        name: title || (cwd && cwd.split(/[\\/]/).filter(Boolean).pop()) || 'session',
      }));
    const { date, workMs, tasks, tools, agents, sessions: active } = today();
    return { seq: claude.seq, now, sessions, usage: claude.usage,
             today: { date, workMs, tasks, tools, agents, sessions: Object.keys(active).length } };
  }

  // Writes only from this computer (hooks and the status-line script run locally).
  const localOnly = ctx => { if (!ctx.local) throw Object.assign(new Error('Only from the computer running the controller, or one it trusts'), { status: 403 }); };

  return {
    render: () => ({ speed: CL_SPEED, parts: renderClaude(status()).map((sc, i) => ({ key: sc.key, jobs: [{ screen: i, frames: sc.frames }] })) }),
    poll: { every: 60 * 1000, run: () => tg.update() },  // "resets in" times move
    state: () => ({ rainbow: !!opts.rainbow }),
    routes: {
      'GET /status': () => status(),
      'POST /hook': ctx => { localOnly(ctx); hookEvent(ctx.body || {}); },  // empty 2xx = success for Claude Code http hooks
      'POST /usage': ctx => {
        localOnly(ctx);
        const pick = w => w && typeof w.used_percentage === 'number' ? { used: w.used_percentage, resets_at: w.resets_at } : null;
        const body = ctx.body || {}, rl = body.rate_limits || {};
        let changed = false;
        // The mod also sends its session's context fill: { session_id, context: { percent, tokens, window } }.
        const s = body.session_id && claude.sessions[body.session_id], cx = body.context;
        if (s && cx && typeof cx.percent === 'number' && cx.percent !== s.context?.percent) {
          s.context = { percent: cx.percent, tokens: cx.tokens, window: cx.window, at: Date.now() };
          changed = true;
        }
        const u = { five_hour: pick(rl.five_hour), seven_day: pick(rl.seven_day), received: Date.now() };
        if (u.five_hour || u.seven_day) {
          if (JSON.stringify([u.five_hour, u.seven_day]) !== JSON.stringify([claude.usage?.five_hour, claude.usage?.seven_day])) changed = true;
          claude.usage = u;
        }
        if (changed) { claude.seq++; tg.update(); }
      },
      'POST /options': ({ body }) => {
        if (typeof body.rainbow === 'boolean') opts.rainbow = body.rainbow;
        tg.save();
        return { rainbow: !!opts.rainbow };
      },
    },
    actions: {
      test: { label: 'test the alert', run: alert },
    },
  };
};
