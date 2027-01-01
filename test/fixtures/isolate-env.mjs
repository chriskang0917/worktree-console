// Tests must never reach the real herdr, Herdr app, Orca or Rex: a run inside one of their tabs would open real tabs, and the console watching them records their repos.
for (const key of Object.keys(process.env)) if (/^(HERDR_|HC_|ORCA_|REX_)|^TERM_PROGRAM$/.test(key)) delete process.env[key];
// Nor the real advisor records, which would put suggestions on the cards.
process.env.ADVISOR_HOME ??= "/nonexistent/wtc-test-advisor";
// Nor the real dev-flow run folders, which would move the stage column.
process.env.SARA_DEV_FLOW_HOME ??= "/nonexistent/wtc-test-sara-dev-flow";
// Nor the browser or a model: recording a decision must open no page and start no preparation.
process.env.WORKTREE_CONSOLE_REVIEW_PAGE ??= "off";
process.env.WORKTREE_CONSOLE_REVIEW_PREP ??= "off";
// Nor the sessions really open on this machine: unreadable means every record counts as open, unless a test names its own folder.
process.env.CLAUDE_SESSIONS_DIR ??= "/nonexistent/wtc-test-claude-sessions";
// Nor the session the tests run in, which is a child and may not change a review.
delete process.env.CLAUDE_CODE_SESSION_ID;
// A test that sets up a Rex tab without the stand-in reaches nothing.
process.env.REX_BIN = "/usr/bin/false";
