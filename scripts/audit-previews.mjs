import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scanRecipes, visibleText } from "../lib/catalog.js";
import { buildPreview } from "../lib/preview.js";

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const reportIndex = args.indexOf("--report");
const reportPath = reportIndex >= 0 ? args[reportIndex + 1] : "";
const explicitDir = args.find((arg, index) => !arg.startsWith("--") && args[index - 1] !== "--report");
const recipesDir = path.resolve(explicitDir || process.env.HANA_RECIPES_DIR || path.join(os.homedir(), ".hanako", "recipes"));

function stateText(html) {
  const match = String(html).match(/<script[^>]*data-card-state[^>]*>([\s\S]*?)<\/script>/i);
  if (!match) return { present: false, length: 0, emptyValues: 0 };
  try {
    const value = JSON.parse(match[1]);
    if (!value || typeof value !== "object" || Array.isArray(value)) return { present: true, length: 0, emptyValues: 0 };
    let length = 0;
    let emptyValues = 0;
    for (const entry of Object.values(value)) {
      const text = typeof entry === "string" ? entry.trim() : entry == null ? "" : JSON.stringify(entry);
      length += text.length;
      if (!text) emptyValues += 1;
    }
    return { present: true, length, emptyValues };
  } catch {
    return { present: true, length: 0, emptyValues: 0, invalid: true };
  }
}

if (!fs.existsSync(recipesDir)) {
  console.error(`recipes directory not found: ${recipesDir}`);
  process.exit(1);
}

const catalog = scanRecipes(recipesDir);
const report = [];
for (const item of catalog.items) {
  const preview = buildPreview(item, recipesDir, { repair: true });
  const templateFile = item.templatePath ? path.join(recipesDir, item.packageId, item.templatePath) : "";
  const source = templateFile && fs.existsSync(templateFile) ? fs.readFileSync(templateFile, "utf8") : "";
  const text = visibleText(source);
  const state = stateText(source);
  const previewState = stateText(preview.html);
  const causes = [];
  if (!item.templatePath) causes.push("reference-only");
  if (preview.issues.some((issue) => issue.kind === "missing-template")) causes.push("missing-template");
  if (preview.issues.some((issue) => issue.kind === "missing-asset")) causes.push("missing-asset");
  if (/\{\{\s*[A-Za-z0-9_.-]+\s*\}\}/.test(source)) causes.push("unresolved-placeholder");
  if (state.invalid) causes.push("invalid-card-state");
  if (previewState.present && previewState.length === 0) causes.push("empty-card-state");
  if (state.present && state.length === 0 && previewState.length > 0) causes.push("state-filled-by-preview");
  if (preview.schematic) causes.push("schematic-preview");
  if (text.length < 4 && !state.present && item.templatePath) causes.push("empty-static-no-state");
  if (text.length < 4 && state.present) causes.push("empty-static-with-state");
  if (/<script\b/i.test(source)) causes.push("runtime-script");
  if (preview.html.length > 900 * 1024) causes.push("preview-too-large");
  report.push({
    id: item.id,
    name: item.name,
    packageId: item.packageId,
    template: item.templatePath,
    htmlBytes: Buffer.byteLength(preview.html),
    sourceBytes: Buffer.byteLength(source),
    staticTextLength: text.length,
    cardState: state,
    previewCardState: previewState,
    issues: preview.issues,
    causes,
    health: preview.health,
  });
}

const summary = {};
const healthSummary = {};
const statusSummary = {};
for (const entry of report) {
  for (const cause of entry.causes) summary[cause] = (summary[cause] || 0) + 1;
  for (const issue of entry.health?.issues || []) healthSummary[issue.code] = (healthSummary[issue.code] || 0) + 1;
  statusSummary[entry.health?.status || "unknown"] = (statusSummary[entry.health?.status || "unknown"] || 0) + 1;
}

const result = { recipesDir, total: report.length, summary, healthSummary, statusSummary, items: report };
if (reportPath) {
  fs.mkdirSync(path.dirname(path.resolve(reportPath)), { recursive: true });
  fs.writeFileSync(path.resolve(reportPath), `${JSON.stringify(result, null, 2)}\n`, "utf8");
}
if (asJson) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`recipes: ${recipesDir}`);
  console.log(`items: ${report.length}`);
  for (const [cause, count] of Object.entries(summary).sort((a, b) => b[1] - a[1])) {
    console.log(`${String(count).padStart(4)}  ${cause}`);
  }
  console.log("\n预览健康状态:");
  for (const [status, count] of Object.entries(statusSummary).sort((a, b) => b[1] - a[1])) {
    console.log(`${String(count).padStart(4)}  ${status}`);
  }
  const needsAttention = report.filter((entry) => ["fail", "suspect"].includes(entry.health?.status));
  if (needsAttention.length) {
    console.log("\n需要处理:");
    for (const entry of needsAttention.slice(0, 30)) {
      console.log(`- ${entry.name} :: ${entry.id}`);
      console.log(`  ${entry.health.status} · ${entry.health.labels.join(", ")}`);
    }
  }
}
