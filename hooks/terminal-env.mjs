// Which terminal manager a process runs in, read from its environment; no imports, so the mod can load it too.

// The innermost manager wins. Only TERM_PROGRAM tells Rex: herdr started inside Rex passes REX_BLOCK on, and the other way round.
export function terminalKind(env = process.env) {
  if (env.TERM_PROGRAM === "rex" && env.REX_BLOCK) return "rex";
  if (env.HERDR_ENV === "1") return "herdr";
  if (env.HC_TERMINAL_ID) return "herdr-app";
  if (env.ORCA_TERMINAL_HANDLE) return "orca";
  return null;
}

// The tab this process runs in, as { kind, handle, paneKey }; null outside all four.
export function terminalTab(env = process.env) {
  const kind = terminalKind(env);
  if (kind === "rex") return { kind, handle: env.REX_BLOCK, paneKey: `rex:${env.REX_BLOCK}` };
  if (kind === "herdr") return { kind, handle: env.HERDR_PANE_ID || null, paneKey: env.HERDR_PANE_ID || null };
  if (kind === "herdr-app") return { kind, handle: env.HC_TERMINAL_ID, paneKey: `hc:${env.HC_TERMINAL_ID}` };
  if (kind === "orca") return { kind, handle: env.ORCA_TERMINAL_HANDLE, paneKey: env.ORCA_PANE_KEY || null };
  return null;
}

export const terminalHandle = (env = process.env) => terminalTab(env)?.handle ?? null;

const TAB_KEYS = new Set(["HERDR_ENV", "HERDR_PANE_ID", "HERDR_TAB_ID", "HERDR_WORKSPACE_ID", "HC_TERMINAL_ID", "HC_SCOPE", "ORCA_TERMINAL_HANDLE", "ORCA_PANE_KEY"]);

// The environment for a background claude: with no tab of its own, its hooks can't take it for the session of this one.
export function withoutTerminal(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([k, v]) => !TAB_KEYS.has(k) && !k.startsWith("REX_") && !(k === "TERM_PROGRAM" && v === "rex")));
}
