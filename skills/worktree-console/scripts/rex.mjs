// Rex as the console's terminal manager. A Rex session is a workspace, its window a tab, a terminal block the handle.
// Read into herdr's snapshot shape, so herdr's status rules apply unchanged.
import crypto from "node:crypto";
import path from "node:path";
import { realpath } from "./lib.mjs";
import { readEvents, transcriptFor, transcriptOf } from "./log.mjs";
import { CONSOLE_TAB, auditRows, draftOf, herdrAgent, herdrTerminals, isPrompt, promptText, readTranscript, repoName, snapshotFrom } from "./herdr.mjs";
import { ompDraftOf } from "./omp.mjs";
import { DEFAULT_LABEL, NAME, REX_TABS as store, blockState, closeBlocks, openTab, pressKey, promptShown, renameWindow, rexTree, screenLines, selfBlock, sendText, sessionNamed, tabIn, typeText, waitReady } from "./rex-cli.mjs";
import { launchArgv } from "./router.mjs";
import { terminalError } from "./terminals.mjs";

const KEY = "rex";

// The session named `console` is the console's own, so a repo of that name gets another one.
const homeOf = (worktreePath) => {
  const name = repoName(worktreePath);
  return name === CONSOLE_TAB ? `${name}-repo` : name;
};

const paneKeyOf = (block) => `${KEY}:${block}`;
const split = (block) => ({ tabId: KEY, leafId: block });
// Block ids are UUIDv7, so their first 48 bits are when the terminal was opened.
const order = (block) => Number.parseInt(block.replace(/^block:/, "").replace(/-/g, "").slice(0, 12), 16);
const inside = (p, root) => p === root || p.startsWith(`${root}${path.sep}`);

function agentRow(block, st, events) {
  const file = st.agent === "omp" ? transcriptFor(block, events) : null;
  const id = st.agent === "claude" ? store.idOf(block, events) : null;
  return {
    pane_id: block,
    agent: st.agent,
    cwd: st.cwd,
    agent_status: st.raw,
    ask: st.ask,
    agent_session: file ? { kind: "path", value: file } : id ? { kind: "id", value: id } : null,
  };
}

// A terminal that closed between the listing and its own reading is left out; one still listed but unreadable fails the
// whole read.
function rexSnapshot({ sessions = true } = {}) {
  const tree = rexTree();
  if (!tree.ok) throw terminalError(NAME, tree);
  const events = sessions ? readEvents() : [];
  const snap = { workspaces: [], tabs: [], panes: [], agents: [] };
  for (const s of tree.sessions) {
    snap.workspaces.push({ workspace_id: s.id, label: s.label });
    for (const w of s.windows) {
      snap.tabs.push({ tab_id: w.id, label: w.label, workspace_id: s.id });
      for (const block of w.blocks) {
        const st = blockState(block);
        if (!st.ok) {
          const now = st.code === "not_found" ? rexTree() : null;
          if (now?.ok && !tabIn(now.sessions, block)) continue;
          throw terminalError(NAME, { code: "unreachable" });
        }
        const cwd = st.cwd ?? store.record(block)?.cwd ?? null;
        snap.panes.push({ pane_id: block, workspace_id: s.id, tab_id: w.id, cwd, agent: st.agent });
        if (st.agent) snap.agents.push({ ...agentRow(block, { ...st, cwd }, events), workspace_id: s.id, tab_id: w.id });
      }
    }
  }
  return snap;
}

const agentOf = (a) => ({ ...herdrAgent(a, screenLines, { asks: promptShown, doubt: true, from: "Rex" }), paneKey: paneKeyOf(a.pane_id) });

function snapshotOr(fn) {
  let snap;
  try {
    snap = rexSnapshot({ sessions: false });
  } catch (error) {
    return { ok: false, code: error.message };
  }
  return fn(snap);
}

export const rexTerminals = {
  name: NAME,
  selfHandle: selfBlock,
  snapshot({ agents = true } = {}) {
    return snapshotFrom(rexSnapshot({ sessions: agents }), { agents, split, order, agentOf });
  },
  terminalList() {
    try {
      return { ok: true, terminals: this.snapshot({ agents: false }).terminals };
    } catch (error) {
      return { ok: false, code: error.message };
    }
  },
  ps() {
    try {
      return { ok: true, worktrees: this.snapshot().ps };
    } catch (error) {
      return { ok: false, code: error.message };
    }
  },
  agentAt(paneKey) {
    return this.agentOf(String(paneKey).slice(KEY.length + 1));
  },
  agentOf(handle) {
    const st = blockState(handle);
    return st.ok && st.agent ? agentOf(agentRow(handle, st, readEvents())) : null;
  },
  lastPrompt(handle) {
    const hooked = transcriptFor(handle);
    const id = store.idOf(handle);
    const file = id ? transcriptOf(id) ?? hooked : hooked;
    const last = ((file && readTranscript(file)?.entries) || []).filter((e) => e.type === "user" && !e.isSidechain && isPrompt(e)).at(-1);
    return last ? promptText(last) : null;
  },
  readScreen(handle) {
    const tail = screenLines(handle);
    return tail ? { ok: true, terminal: { tail, draft: draftOf(tail), ...(ompDraftOf(tail) !== null ? { omp: true } : {}) } } : { ok: false, code: "unreadable" };
  },
  send(handle, text, { enter = false } = {}) {
    return enter ? sendText(handle, text) : typeText(handle, text);
  },
  type: typeText,
  key: pressKey,
  // Every tab it opens has a name; a repo without its session gets one named after it. The session id is chosen here,
  // so its transcript is known before any hook runs.
  create(worktreePath, { args = [], label = null, name = null, workspace = null, timeoutMs = 60000, backend = null } = {}) {
    const at = args.indexOf("--resume");
    const resumed = at >= 0 ? args[at + 1] ?? null : null;
    const omp = backend?.backend === "omp";
    const sessionId = omp ? null : resumed ?? (args.includes("--continue") ? null : crypto.randomUUID());
    const opened = openTab({
      session: workspace,
      sessionLabel: homeOf(worktreePath),
      label: label ?? name ?? path.basename(worktreePath),
      cwd: worktreePath,
      argv: omp ? launchArgv(backend, { args }) : ["claude", ...(name ? ["--name", name] : []), ...(sessionId && !resumed ? ["--session-id", sessionId] : []), ...args],
      opened: (block) => store.remember(block, sessionId, realpath(worktreePath)),
    });
    if (!opened.ok) return opened;
    const ready = waitReady(opened.block, timeoutMs);
    return { ok: true, handle: opened.block, ready: ready.ok, code: ready.ok ? null : ready.code };
  },
  moveTarget(handle, worktreePath, to = null) {
    const tree = rexTree();
    if (!tree.ok) return tree;
    const name = to ?? homeOf(worktreePath);
    const workspace = sessionNamed(tree.sessions, name)?.id ?? null;
    if (to && !workspace) return { ok: false, code: "no-workspace", name };
    return { ok: true, name, workspace, already: !!workspace && workspace === tabIn(tree.sessions, handle)?.session.id };
  },
  sessionOf: (handle) => store.idOf(handle),
  waitReady,
  // Agents in the worktree and tabs the console opened there; a shell the person opened themselves stays.
  closeWorktree(worktreePath) {
    const root = realpath(worktreePath);
    return snapshotOr((snap) => closeBlocks(snap.panes.filter((p) => p.pane_id !== selfBlock() && (p.agent || store.record(p.pane_id)) && inside(realpath(p.cwd || "/"), root)).map((p) => p.pane_id)));
  },
  closeTab: (handle) => closeBlocks([handle]),
  renameTab(handle, label) {
    if (!store.record(handle)) return { ok: false, code: "不是中控台開的分頁，不改名" };
    const tree = rexTree();
    if (!tree.ok) return tree;
    const at = tabIn(tree.sessions, handle);
    return at ? renameWindow(at.session.id, at.window.id, label) : { ok: false, code: "not_found" };
  },
  // The console's own tab is always `console`; one it opened that still has Rex's default name gets its session's.
  nameTabs(rows, terminals, self) {
    const labels = new Map(rows.flatMap((r) => r.sessions.filter((s) => s.handle).map((s) => [s.handle, r.given ?? r.ticket ?? (r.branch || path.basename(r.path))])));
    const done = [];
    for (const t of terminals) {
      const label = t.handle === self ? CONSOLE_TAB : DEFAULT_LABEL.test(t.tabLabel ?? "") && store.record(t.handle) ? labels.get(t.handle) : null;
      if (!label || t.tabLabel === label) continue;
      if (renameWindow(t.workspace, t.tab, label).ok) done.push({ tab: t.tab, label });
    }
    return done;
  },
  linearIssue: (...args) => herdrTerminals.linearIssue(...args),
  linearTodo: (...args) => herdrTerminals.linearTodo(...args),
  audit(rows) {
    auditRows(rows, { terminal: NAME });
  },
};
