# Claude status

Shows what your Claude Code sessions are doing.
- **Screen 1:** the overall state. It flashes when a session needs you, with its question or the action
  to approve; while one session works, the tool it's running and the task time.
- **Screen 2:** your session (5-hour) usage, or, on plans without a 5-hour window, the context fill of the
  session that reported last.
- **Screen 3:** your weekly usage.
- **Screen 4:** each session, those waiting on you first: its state, its total work time (Σ), and the tool,
  question or action, or its task, subagent and tool counts.
- **Screen 5:** today's totals: agent time, tasks, subagents, tool calls and sessions (kept in memory, so
  they start over at midnight and when the controller restarts).

Tool labels never show a command line, which can hold secrets: only Claude's description of a command, a
file name, a search pattern or a host. A question Claude asks in plain text (the last line of its reply)
is the only reply text shown.

It can also turn the edge light rainbow for 2 minutes when a session asks a question or needs
permission.

Setup: Claude Code hooks POST to `http://127.0.0.1:8080/api/claude/hook` (the events are listed in the main
README). Usage and the context fill reach
`/api/claude/usage` from the `timesgate-usage` mod in `claude-mod/` (terminal and desktop app), or from
the terminal's status line running `claude-statusline.js`. Both are accepted only from the computer running the controller, or one listed in
`data/trusted.json` (e.g. your PC, when the controller runs on a Raspberry Pi).
