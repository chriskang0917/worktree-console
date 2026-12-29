import fs from "node:fs";
import path from "node:path";

export function frontmatter(text) {
  const m = text.match(/^---\n[\s\S]*?\n---\n/);
  return m ? m[0] : "";
}

export function sections(text) {
  const body = text.slice(frontmatter(text).length);
  const out = [{ heading: null, lines: [] }];
  for (const line of body.split("\n")) {
    if (line.startsWith("## ")) out.push({ heading: line.slice(3).trim(), lines: [] });
    else if (line.trim()) out.at(-1).lines.push(line);
  }
  return out;
}

export function skillFiles(dir) {
  const refDir = path.join(dir, "references");
  const refs = fs.existsSync(refDir)
    ? fs.readdirSync(refDir).filter((f) => f.endsWith(".md") && f !== "console-prompt.md").sort()
    : [];
  return {
    main: fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"),
    refs: Object.fromEntries(refs.map((f) => [f, fs.readFileSync(path.join(refDir, f), "utf8")])),
  };
}

export function missingLines(fixture, dir, { rewritable = [] } = {}) {
  const { main, refs } = skillFiles(dir);
  const mainSections = sections(main);
  const all = [...mainSections, ...Object.values(refs).flatMap((t) => sections(t))].filter((s) => s.heading !== null);
  const errors = [];
  for (const s of sections(fixture)) {
    const dests = s.heading === null ? [mainSections[0]] : all.filter((d) => d.heading.startsWith(s.heading));
    if (!dests.length) errors.push(`no heading starts with "## ${s.heading}"`);
    const ptr = new Map(dests.map((d) => [d, 0]));
    for (const line of s.lines) {
      if (rewritable.includes(line)) continue;
      const d = dests.find((x) => x.lines.indexOf(line, ptr.get(x)) >= 0);
      if (!d) {
        errors.push(`[${s.heading ?? "preamble"}] missing or out of order: ${line}`);
        continue;
      }
      ptr.set(d, d.lines.indexOf(line, ptr.get(d)) + 1);
    }
  }
  return errors;
}

export function tableProblems(fixture, dir, required) {
  const { main, refs } = skillFiles(dir);
  const original = sections(fixture).map((s) => s.heading).filter(Boolean);
  const table = sections(main).find((s) => s.heading === "用到才讀");
  if (!table) return ["main file has no ## 用到才讀"];
  const errors = [];
  const entries = [];
  for (const row of table.lines.filter((l) => l.startsWith("|")).slice(2)) {
    const cells = row.split("|").slice(1, -1);
    const files = [...row.matchAll(/`([\w-]+\.md)`/g)].map((m) => m[1]);
    const names = [...cells.at(-1).matchAll(/〈([^〉]+)〉/g)].map((m) => m[1]);
    for (const f of files) if (!refs[f]) errors.push(`table lists missing file ${f}`);
    for (const n of names) {
      const file = files.find((f) => refs[f] && sections(refs[f]).some((s) => s.heading?.startsWith(n)));
      if (!file) errors.push(`table entry 〈${n}〉 is not a heading in ${files.join(", ")}`);
      else entries.push({ name: n, file });
    }
  }
  for (const f of Object.keys(refs)) if (!entries.some((e) => e.file === f)) errors.push(`references/${f} is not in the table`);
  const tableText = table.lines.join("\n");
  for (const r of required) if (!tableText.includes(r)) errors.push(`table does not mention 「${r}」`);
  const has = (text, x) => sections(text).some((s) => s.heading?.startsWith(x));
  for (const [name, text] of [["SKILL.md", main], ...Object.entries(refs)]) {
    const scan = name === "SKILL.md" ? text.replace(table.lines.join("\n"), "") : text;
    for (const [, x] of scan.matchAll(/〈([^〉]+)〉/g)) {
      if (!original.some((h) => h.startsWith(x) || x.startsWith(h))) continue;
      if (has(text, x) || has(main, x)) continue;
      if (entries.some((e) => (e.name.startsWith(x) || x.startsWith(e.name)) && has(refs[e.file], x))) continue;
      errors.push(`${name} mentions 〈${x}〉 but it is neither in that file nor in the table`);
    }
  }
  return errors;
}

export function sectionLines(text, heading) {
  return sections(text).find((s) => s.heading === heading)?.lines ?? [];
}
