// Starts the review page's server at login with a macOS LaunchAgent; written only when the user asks for it.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { consoleHome } from "./lib.mjs";
import { logDir, real } from "./review.mjs";

export const LABEL = "com.worktree-console.review-page";
const SERVER = fileURLToPath(new URL("./review-page.mjs", import.meta.url));
// `runningPage` knows the server by "review-page.mjs" in its command line, so this name ends in it.
const launcherFile = (home) => path.join(home, "start-review-page.mjs");

// A plugin update installs beside the old version, whose folder goes away later: the newest one there is looked up at each login.
export const launcher = (server) => `import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const server = ${JSON.stringify(server)};
const root = path.resolve(path.dirname(server), "../../..");
const version = /^\\d+\\.\\d+\\.\\d+$/;
let found = [server];
if (version.test(path.basename(root))) {
  const all = path.dirname(root);
  const names = fs.existsSync(all) ? fs.readdirSync(all).filter((n) => version.test(n)) : [];
  found = names.sort((a, b) => b.localeCompare(a, "en", { numeric: true })).map((n) => path.join(all, n, path.relative(root, server)));
}
const file = found.find((f) => fs.existsSync(f));
if (!file) process.exit(0);
await import(pathToFileURL(file).href);
`;

const xml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Homebrew's own path changes with each update; its link does not.
function nodePath() {
  const links = ["/opt/homebrew/bin/node", "/usr/local/bin/node"];
  return links.find((l) => fs.existsSync(l) && real(l) === real(process.execPath)) ?? process.execPath;
}

export function plist({ node, script, env }) {
  const vars = Object.entries(env).map(([k, v]) => `    <key>${xml(k)}</key>\n    <string>${xml(v)}</string>`);
  // Restarted after a crash only: a server that leaves because a newer one took over exits with 0.
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(node)}</string>
    <string>${xml(script)}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${vars.join("\n")}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
</dict>
</plist>
`;
}

function launchEnv(node) {
  // fnm's per-shell folders are gone after a restart.
  const dirs = [path.dirname(node), ...String(process.env.PATH ?? "").split(":").filter((d) => d && !d.includes("fnm_multishells"))];
  const env = { PATH: [...new Set(dirs)].join(":"), WORKTREE_CONSOLE_NO_SELF: "1" };
  for (const k of ["WORKTREE_CONSOLE_LOG_DIR", "WORKTREE_CONSOLE_HOME", "CLAUDE_CONFIG_DIR"]) if (process.env[k]) env[k] = process.env[k];
  return env;
}

const runLaunchctl = (args) => spawnSync("/bin/launchctl", args, { encoding: "utf8" });

export function autostart(word, { platform = process.platform, agents = path.join(os.homedir(), "Library", "LaunchAgents"), home = consoleHome(), launchctl = runLaunchctl } = {}) {
  if (platform !== "darwin") return { ok: false, line: "開機自動啟動只支援 macOS" };
  const file = path.join(agents, `${LABEL}.plist`);
  const script = launcherFile(home);
  const domain = `gui/${process.getuid()}`;
  if (word === "status") return { ok: true, line: fs.existsSync(file) ? `開機自動啟動：已開啟（${file}）` : "開機自動啟動：沒有開啟" };
  if (word === "off") {
    launchctl(["bootout", `${domain}/${LABEL}`]);
    for (const f of [file, script]) fs.rmSync(f, { force: true });
    return { ok: true, line: "已關掉審核頁的開機自動啟動" };
  }
  if (word !== "on") return { ok: false, line: "用法：console.mjs review autostart <on|off|status>" };
  const node = nodePath();
  for (const d of [agents, home, logDir()]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(script, launcher(SERVER));
  fs.writeFileSync(file, plist({ node, script, env: launchEnv(node) }));
  launchctl(["bootout", `${domain}/${LABEL}`]);
  const r = launchctl(["bootstrap", domain, file]);
  if (r.status !== 0) {
    for (const f of [file, script]) fs.rmSync(f, { force: true });
    return { ok: false, line: `沒有開啟，系統不收這個設定：${String(r.stderr ?? "").trim() || `launchctl 回 ${r.status}`}` };
  }
  return { ok: true, line: `已開啟：登入後自動啟動審核頁（${file}）` };
}
