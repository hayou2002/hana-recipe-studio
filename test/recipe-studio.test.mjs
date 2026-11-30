import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { categoryOf, classify, scanRecipes } from "../lib/catalog.js";
import { buildPreview } from "../lib/preview.js";
import { buildReferenceMarkdown, buildToolRecipe } from "../lib/reference.js";
import { aiOrganize, localOrganize } from "../lib/organize.js";
import { addCategory, createPreferencesStore, mergeCatalog, migratePreferences, orderedCategoryList, removeCategory, renameCategory, reorderCategories, restoreCategory } from "../lib/store.js";

function tempRecipes() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "recipe-studio-test-"));
  const dir = path.join(root, "sample-recipe");
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), `---
name: sample-recipe
description: 一个用于测试的配方包。
profile: card-skill
default-enabled: true
---

# Sample

- \`assets/sample.card.html\` — 测试卡片。一张用于验证预览与引用的卡片。
`, "utf8");
  fs.writeFileSync(path.join(dir, "assets", "sample.card.html"), `<!doctype html>
<html><head><meta charset="utf-8"><link rel="stylesheet" href="assets/style.css"></head>
<body><h1>{{title}}</h1><p>{{body}}</p><img src="assets/missing.png"></body></html>`, "utf8");
  fs.writeFileSync(path.join(dir, "assets", "style.css"), "body{background:#fff;color:#222}", "utf8");
  return root;
}

test("scans a recipe package and its card template", () => {
  const root = tempRecipes();
  const catalog = scanRecipes(root);
  assert.equal(catalog.packages.length, 1);
  assert.equal(catalog.items.length, 1);
  const item = catalog.items[0];
  assert.equal(item.id, "sample-recipe::assets/sample.card.html");
  assert.equal(item.name, "测试卡片");
  assert.equal(item.requiredFields.length, 0);
  assert.equal(item.issues.some((issue) => issue.kind === "missing-assets"), true);
  assert.equal(catalog.stats.issues, 1);
});

test("builds a repaired preview and fills placeholders", () => {
  const root = tempRecipes();
  const item = scanRecipes(root).items[0];
  const preview = buildPreview(item, root, { repair: true });
  assert.match(preview.html, /background:#fff/);
  assert.match(preview.html, /示例正文|测试卡片/);
  assert.doesNotMatch(preview.html, /\{\{title\}\}/);
  assert.equal(preview.issues.some((issue) => issue.kind === "missing-asset"), true);
  assert.equal(preview.repaired, true);
});

test("preview hides scrollbars without disabling scrolling", () => {
  const root = tempRecipes();
  const item = scanRecipes(root).items[0];
  const preview = buildPreview(item, root, { repair: true });
  assert.match(preview.html, /scrollbar-width:none/);
  assert.match(preview.html, /::-webkit-scrollbar\{width:0!important/);
  assert.doesNotMatch(preview.html, /overflow-y:hidden/);
});

test("reference and tool text carry the recipe identity", () => {
  const root = tempRecipes();
  const item = scanRecipes(root).items[0];
  const markdown = buildReferenceMarkdown([item], { intent: "周报页面" });
  assert.match(markdown, /配方引用 · 周报页面/);
  assert.match(markdown, /@recipe:sample-recipe::assets\/sample\.card\.html/);
  const tool = buildToolRecipe(item);
  assert.match(tool, /sample-recipe/);
  assert.match(tool, /show_card/);
});

test("local organize always returns a category and tags", () => {
  const root = tempRecipes();
  const item = scanRecipes(root).items[0];
  const organized = localOrganize({ ...item, category: "不存在的分类" });
  assert.equal(typeof organized.category, "string");
  assert.equal(organized.category.length > 0, true);
  assert.equal(Array.isArray(organized.tags), true);
});

test("ai organize falls back to the current host model", async () => {
  const root = tempRecipes();
  const item = scanRecipes(root).items[0];
  const requests = [];
  const sdk = {
    models: {
      utility: async () => {
        throw new Error("upstream_unavailable");
      },
      list: async () => ({
        models: [{ provider: "magpie", id: "group/deepseek-v4.1-flash", isCurrent: true, input: ["text"] }],
      }),
      async *streamEvents(request) {
        requests.push(request);
        const json = JSON.stringify({
          items: [{
            id: item.id,
            name: "测试卡片",
            description: "用于验证回退整理的中文说明。",
            category: "资料与凭证",
            tags: ["测试"],
          }],
        });
        yield { type: "text-delta", delta: json };
        yield { type: "done", assistant: { content: [{ type: "text", text: json }] } };
      },
    },
  };
  const result = await aiOrganize(sdk, [item]);
  assert.equal(result.errors.length, 0);
  assert.deepEqual(result.models, ["magpie/group/deepseek-v4.1-flash"]);
  assert.equal(result.results[0].name, "测试卡片");
  assert.equal(result.results[0].category, "资料与凭证");
  assert.equal(result.results[0].translatedAt.length > 0, true);
  assert.equal(requests.length, 1);
});

test("classification follows primary purpose before visual modifiers", () => {
  assert.equal(classify("自动化摘要：看板 dashboard，展示指标"), "数据与报告");
  assert.equal(classify("一个极简风格的报价对比模板，帮助选型"), "对比与决策");
  assert.equal(classify("提问卡片，让读者勾选并输入补充信息"), "交互卡片");
  assert.equal(classify("pixel art character illustration 生图画风"), "图像与插画");
  assert.equal(classify("杂志编辑排版模板，极简版式"), "版式与构图");
  assert.equal(classify("暗黑科技主题，霓虹光效和扫描线"), "配色与风格");
  assert.equal(categoryOf("参考与文档"), "资料与凭证");
});

test("custom categories persist and participate in future classification", () => {
  const root = tempRecipes();
  const store = createPreferencesStore(path.join(root, "app-data"));
  const catalog = scanRecipes(root);
  addCategory(store, "项目复盘");
  const merged = mergeCatalog(catalog, store.read());
  assert.equal(merged.categories.includes("项目复盘"), true);
  assert.equal(categoryOf("项目复盘", "其他", merged.categories), "项目复盘");
});

test("category order, rename and removal persist in the workspace", () => {
  const root = tempRecipes();
  const store = createPreferencesStore(path.join(root, "app-data"));
  addCategory(store, "项目复盘");
  reorderCategories(store, ["项目复盘", "数据与报告"]);
  const ordered = orderedCategoryList(store.read(), ["交互卡片", "数据与报告", "其他"]);
  assert.equal(ordered[0], "项目复盘");
  assert.equal(ordered[1], "数据与报告");
  renameCategory(store, "项目复盘", "复盘归档");
  assert.equal(store.read().categories.includes("复盘归档"), true);
  removeCategory(store, "复盘归档");
  assert.equal(store.read().categories.includes("复盘归档"), false);
});

test("built-in categories can be dissolved and restored", () => {
  const root = tempRecipes();
  const store = createPreferencesStore(path.join(root, "app-data"));
  const catalog = scanRecipes(root);
  const merged = mergeCatalog(catalog, store.read());
  assert.throws(() => renameCategory(store, "not-custom", "x"), /内置分类不能重命名/);
  removeCategory(store, "交互卡片");
  assert.equal(orderedCategoryList(store.read(), ["交互卡片", "其他"]).includes("交互卡片"), false);
  assert.equal(store.read().hiddenCategories.includes("交互卡片"), true);
  restoreCategory(store, "交互卡片");
  assert.equal(store.read().hiddenCategories.includes("交互卡片"), false);
  assert.equal(orderedCategoryList(store.read(), ["交互卡片", "其他"]).includes("交互卡片"), true);
  assert.equal(merged.items.length, 1);
});

test("legacy preferences migrate to the new taxonomy", () => {
  const root = tempRecipes();
  const file = path.join(root, "app-data", "preferences.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    version: 2,
    organized: {
      a: { name: "大峡谷便签", description: "", category: "交互与工具", tags: ["便签"] },
      b: { name: "暗黑科技（B-01）", description: "", category: "版式与风格", tags: ["暗黑", "霓虹"] },
    },
  }), "utf8");
  const store = createPreferencesStore(path.join(root, "app-data"));
  migratePreferences(store);
  const prefs = store.read();
  assert.equal(prefs.taxonomyVersion, 4);
  assert.equal(prefs.organized.a.category, "交互卡片");
  assert.equal(prefs.organized.b.category, "配色与风格");
});

test("compact preview keeps a fixed desktop stage for thumbnails", () => {
  const root = tempRecipes();
  const item = scanRecipes(root).items[0];
  const preview = buildPreview(item, root, { repair: true, compact: true });
  assert.match(preview.html, /data-rs-thumb-fixed/);
  assert.doesNotMatch(preview.html, /style\.zoom/);
});

test("preview fills empty card state with readable sample content", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "recipe-studio-state-"));
  const dir = path.join(root, "state-note");
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), `---
name: state-note
description: 空状态预览测试。
profile: card-skill
---

- \`assets/state.card.html\` — 测试卡片。用于检查空状态补全。
`, "utf8");
  fs.writeFileSync(path.join(dir, "assets", "state.card.html"), `<!doctype html><html><head>
<script type="application/json" data-card-state>{"title":"","body":""}</script>
</head><body><h1 id="title"></h1><p id="body"></p></body></html>`, "utf8");
  const item = scanRecipes(root).items[0];
  const preview = buildPreview(item, root, { repair: true });
  assert.match(preview.html, /"title":"测试卡片"/);
  assert.match(preview.html, /这是一段用于预览版式与留白的示例内容/);
});

test("preview inlines a bundled image once instead of duplicating its data URI", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "recipe-studio-image-"));
  const dir = path.join(root, "image-note");
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), `---
name: image-note
description: 图片预览测试。
profile: card-skill
---

- \`assets/image.card.html\` — 图片卡片。用于检查图片内联。
`, "utf8");
  fs.writeFileSync(
    path.join(dir, "assets", "photo.png"),
    Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"),
  );
  fs.writeFileSync(path.join(dir, "assets", "image.card.html"), `<!doctype html>
<html><head><meta charset="utf-8"><title>Image note</title></head>
<body><h1>图片卡片</h1><img src="assets/photo.png" alt="样例"></body></html>`, "utf8");
  const item = scanRecipes(root).items[0];
  const preview = buildPreview(item, root, { repair: true });
  assert.equal((preview.html.match(/data:image\/png;base64,/g) || []).length, 1);
});
