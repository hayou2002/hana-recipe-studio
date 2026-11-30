const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

function unquote(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    return text.slice(1, -1);
  }
  return text;
}

export function parseFrontmatter(text) {
  const source = String(text ?? "");
  const match = source.match(FRONTMATTER_RE);
  if (!match) return { data: {}, body: source };
  const data = {};
  for (const line of match[1].split(/\r?\n/)) {
    if (!line || /^\s*#/.test(line) || /^\s{2,}/.test(line)) continue;
    const found = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!found) continue;
    data[found[1]] = unquote(found[2].replace(/\s+#.*$/, ""));
  }
  return { data, body: source.slice(match[0].length) };
}

export function firstParagraph(text, maxLength = 240) {
  const body = String(text ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^#+\s*/gm, "")
    .replace(/\r/g, "")
    .split(/\n\s*\n/)
    .map((part) => part.replace(/\s+/g, " ").trim())
    .find((part) => part && !part.startsWith("|") && !part.startsWith("<"));
  return String(body || "").slice(0, maxLength);
}
