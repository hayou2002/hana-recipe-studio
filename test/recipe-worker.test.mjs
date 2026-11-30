import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createRecipeWorker } from "../lib/recipe-worker-client.js";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function addPackage(root, name) {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), `---
name: ${name}
description: ${name} 测试配方。
profile: card-skill
---

- \`assets/sample.card.html\` — 测试卡片。用于验证扫描缓存。
`, "utf8");
  fs.writeFileSync(path.join(dir, "assets", "sample.card.html"), `<!doctype html>
<html><head><meta charset="utf-8"><title>${name}</title></head><body><h1>${name}</h1></body></html>`, "utf8");
}

test("worker reuses its catalog cache until an explicit refresh", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "recipe-studio-worker-"));
  addPackage(root, "first-card");
  const worker = createRecipeWorker({ appDir: APP_DIR, recipesDir: root });
  t.after(() => worker.close());

  const first = await worker.request("catalog", { refresh: true });
  assert.equal(first.items.length, 1);

  addPackage(root, "second-card");
  const cached = await worker.request("catalog", { refresh: false });
  assert.equal(cached.items.length, 1);

  const refreshed = await worker.request("catalog", { refresh: true });
  assert.equal(refreshed.items.length, 2);
});
