# Runtime telemetry
The host forwards sanitized turn, command, tool and file activity, plus native usage. It journals events before sending and waits for server event acknowledgements before sending an operation receipt (protocol 2). Retries retain event IDs. No prompts, tool arguments, results, file contents, or credentials are transmitted.
- Codex: additive differences of app-server thread totals; persisted baseline across resumes. If an old session has no baseline or counters reset, use native last usage rather than historical totals.
- Claude: terminal result usage per invocation; input includes cache read and cache creation; cache counters are subsets.
- Antigravity: completed step usage; omit overlapping cumulative result, except new-session result-only fallback. Input, cached input and total are native counters (not necessarily inclusive), so do not sum cache counters into total.
Unknown counts are omitted, not estimated. Reasoning/thinking is an output subset. Totals are native usage, not charges or subscription quota.
