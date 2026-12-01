import fs from "node:fs";
import path from "node:path";
import { scanRecipes, visibleText } from "./catalog.js";
import { buildPreview } from "./preview.js";

const args = process.argv.slice(2);
const recipesDir = args[0] ? path.resolve(args[0]) : "";
if (!recipesDir) {
  process.stderr.write("recipe-studio worker: missing recipes directory\n");
  process.exit(1);
}

let buffer = "";
let catalogCache = null;
const SELF_IDLE_MS = 120_000;
let idleTimer = setTimeout(() => process.exit(0), SELF_IDLE_MS);
idleTimer.unref?.();

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  idleTimer.refresh();
  buffer += chunk;
  let at;
  while ((at = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, at).trim();
    buffer = buffer.slice(at + 1);
    if (!line) continue;
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      continue;
    }
    handle(request);
  }
});
process.stdin.on("end", () => process.exit(0));
process.stdin.on("close", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
process.on("SIGINT", () => process.exit(0));

function send(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function catalog(refresh = false) {
  if (refresh || !catalogCache) catalogCache = scanRecipes(recipesDir);
  return catalogCache;
}

function findItem(id) {
  return catalog(false).items.find((item) => item.id === id) || null;
}

function textFor(item) {
  if (!item?.templatePath) return item?.description || "";
  try {
    return visibleText(fs.readFileSync(path.join(recipesDir, item.packageId, item.templatePath), "utf8")).slice(0, 1200);
  } catch {
    return item.description || "";
  }
}

function handle(request) {
  try {
    if (!request || typeof request !== "object" || typeof request.id !== "number") return;
    if (request.action === "catalog") {
      send({ id: request.id, ok: true, result: catalog(request.payload?.refresh === true) });
      return;
    }
    if (request.action === "preview") {
      const id = String(request.payload?.id || "");
      const item = findItem(id);
      if (!item) throw new Error("配方不存在");
      send({
        id: request.id,
        ok: true,
        result: buildPreview(item, recipesDir, {
          repair: request.payload?.repair !== false,
          compact: request.payload?.compact === true,
        }),
      });
      return;
    }
    if (request.action === "text") {
      const id = String(request.payload?.id || "");
      const item = findItem(id);
      if (!item) throw new Error("配方不存在");
      send({ id: request.id, ok: true, result: { text: textFor(item) } });
      return;
    }
    if (request.action === "health") {
      send({
        id: request.id,
        ok: true,
        result: {
          ready: fs.existsSync(recipesDir),
          recipesDir: path.basename(recipesDir),
        },
      });
      return;
    }
    throw new Error(`未知动作:${String(request.action || "")}`);
  } catch (error) {
    send({
      id: Number(request?.id) || 0,
      ok: false,
      error: String(error?.message || error),
    });
  }
}
