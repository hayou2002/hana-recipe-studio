import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { scanRecipes } from "../lib/catalog.js";
import { buildPreview, buildSchematic } from "../lib/preview.js";

function makePackage(name, cardHtml) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "recipe-studio-health-"));
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), `---
name: ${name}
description: 预览健康测试。
profile: card-skill
---

- \`assets/sample.card.html\` — 测试卡片。用于验证预览健康分类。
`, "utf8");
  fs.writeFileSync(path.join(dir, "assets", "sample.card.html"), cardHtml, "utf8");
  return root;
}

test("placeholder repair is reported as fixed instead of a remaining error", () => {
  const root = makePackage(
    "placeholder-card",
    `<!doctype html><html><head></head><body><h1>{{title}}</h1><p>{{body}}</p></body></html>`,
  );
  const item = scanRecipes(root).items[0];
  const preview = buildPreview(item, root, { repair: true });
  assert.equal(preview.health.status, "fixed");
  assert.equal(preview.health.issues.some((issue) => issue.code === "content.unresolved-placeholder" && issue.resolved), true);
  assert.match(preview.html, /data-rs-health="fixed"/);
  assert.match(preview.html, /data-recipe-studio-health/);
});

test("empty card state is filled and marked resolved", () => {
  const root = makePackage(
    "state-card",
    `<!doctype html><html><head><script type="application/json" data-card-state>{"title":"","body":""}</script></head><body><h1 id="title"></h1><p id="body"></p></body></html>`,
  );
  const item = scanRecipes(root).items[0];
  const preview = buildPreview(item, root, { repair: true });
  assert.equal(preview.health.status, "fixed");
  assert.equal(preview.health.issues.some((issue) => issue.code === "content.empty-card-state" && issue.resolved), true);
});

test("missing image is a fixed placeholder issue while missing style stays failing", () => {
  const imageRoot = makePackage(
    "image-card",
    `<!doctype html><html><head><link rel="stylesheet" href="assets/style.css"></head><body><h1>图片</h1><img src="assets/missing.png"></body></html>`,
  );
  fs.writeFileSync(path.join(imageRoot, "image-card", "assets", "style.css"), "body{color:#222;background:#fff}", "utf8");
  const item = scanRecipes(imageRoot).items[0];
  const imagePreview = buildPreview(item, imageRoot, { repair: true });
  assert.equal(imagePreview.health.status, "fixed");
  assert.equal(imagePreview.health.issues.some((issue) => issue.code === "asset.missing-image" && issue.resolved), true);

  const styleRoot = makePackage(
    "style-card",
    `<!doctype html><html><head><link rel="stylesheet" href="assets/missing.css"></head><body><h1>样式</h1></body></html>`,
  );
  const styleItem = scanRecipes(styleRoot).items[0];
  const stylePreview = buildPreview(styleItem, styleRoot, { repair: true });
  assert.equal(stylePreview.health.status, "fail");
  assert.equal(stylePreview.health.issues.some((issue) => issue.code === "asset.missing-style"), true);
});

test("schematic fallback is a suspect preview, not a hard render failure", () => {
  const root = makePackage(
    "fallback-card",
    `<!doctype html><html><head></head><body><script>window.card.data.get().then(function(){});</script></body></html>`,
  );
  const item = scanRecipes(root).items[0];
  const preview = buildPreview(item, root, { repair: true });
  assert.equal(preview.schematic, true);
  assert.equal(preview.health.status, "suspect");
  assert.equal(preview.health.issues.some((issue) => issue.code === "render.preview-fallback"), true);
});

test("schematic previews use the current category palette and labels", () => {
  const preview = buildSchematic({
    name: "主题色示意",
    description: "验证新分类不会回退到默认灰色。",
    category: "配色与风格",
    requiredFields: [],
    fields: [],
  });
  assert.match(preview.html, /--rs-accent:#6C4B8A/);
  assert.match(preview.html, /主题色/);
});
