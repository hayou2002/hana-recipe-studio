import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { scanRecipes } from "../lib/catalog.js";
import { buildPreview } from "../lib/preview.js";

const args = process.argv.slice(2);
const full = args.includes("--full");
const asJson = args.includes("--json");
const fast = args.includes("--fast");
const screenshots = args.includes("--screenshots");
const prodIndex = args.indexOf("--only");
const only = prodIndex >= 0 ? String(args[prodIndex + 1] || "") : "";
const reportIndex = args.indexOf("--report");
const reportPath = reportIndex >= 0 ? args[reportIndex + 1] : "";
const recipesDir = path.resolve(
  process.env.HANA_RECIPES_DIR || path.join(os.homedir(), ".hanako", "recipes"),
);
const outDir = path.resolve(".preview-audit", "rendered");
fs.mkdirSync(outDir, { recursive: true });

function firstExisting(candidates) {
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return "";
}

function defaultPlaywrightPath() {
  const roots = [
    "C:\\Users\\Administrator\\AppData\\Local\\Programs\\Python\\Python315",
    "C:\\Users\\Administrator\\AppData\\Local\\Programs\\Python\\Python314",
    "C:\\Users\\Administrator\\AppData\\Local\\Programs\\Python\\Python313",
    "C:\\Users\\Administrator\\AppData\\Local\\Programs\\Python\\Python312",
  ].map((root) => path.join(root, "Lib", "site-packages", "playwright", "driver", "package", "index.mjs"));
  return firstExisting([...roots, path.join(os.homedir(), "AppData", "Local", "Programs", "Python", "Python315", "Lib", "site-packages", "playwright", "driver", "package", "index.mjs")]);
}

function defaultExecutable() {
  if (process.env.PLAYWRIGHT_EXECUTABLE) return process.env.PLAYWRIGHT_EXECUTABLE;
  const root = path.join(os.homedir(), "AppData", "Local", "ms-playwright");
  if (!fs.existsSync(root)) return "";
  const candidates = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^chromium-\d+$/.test(entry.name))
    .map((entry) => path.join(root, entry.name, "chrome-win", "chrome.exe"))
    .filter((file) => fs.existsSync(file))
    .sort()
    .reverse();
  return candidates[0] || "";
}

const playwrightPath = process.env.PLAYWRIGHT_PATH || defaultPlaywrightPath();
const executablePath = defaultExecutable();
if (!playwrightPath) {
  console.error("找不到 Playwright：请设置 PLAYWRIGHT_PATH，或安装 Node/Python Playwright。");
  process.exit(2);
}

const playwright = await import(pathToFileURL(path.resolve(playwrightPath)).href);
const chromium = playwright.chromium || playwright.default?.chromium;
const browser = await chromium.launch({ headless: true, executablePath: executablePath || undefined });
const page = await browser.newPage({ viewport: { width: full ? 980 : 380, height: full ? 760 : 240 } });

const catalog = scanRecipes(recipesDir);
const items = only ? catalog.items.filter((item) => item.id.includes(only) || item.name.includes(only)) : catalog.items;
const rows = [];

for (const item of items) {
  if (!item.templatePath) continue;
  const preview = buildPreview(item, recipesDir, { repair: true, compact: !full });
  const safe = item.id.replace(/[^a-z0-9._-]+/gi, "_").slice(0, 120);
  const htmlFile = path.join(outDir, `${safe}.html`);
  fs.writeFileSync(htmlFile, preview.html, "utf8");
  await page.setViewportSize({ width: full ? 980 : 380, height: full ? 760 : 240 });
  await page.goto(`file:///${htmlFile.replace(/\\/g, "/")}`);
  await page.waitForTimeout(fast ? 1100 : 2100);
  const metrics = await page.evaluate(() => {
    const payloadNode = document.querySelector('script[type="application/json"][data-recipe-studio-health]');
    let payload = null;
    try {
      payload = JSON.parse(payloadNode?.textContent || 'null');
    } catch {
      payload = null;
    }
    const bodyText = (document.body?.innerText || "").replace(/\s+/g, " ").trim();
    return {
      health: document.documentElement.getAttribute("data-rs-health") || payload?.status || "unknown",
      issueCodes: (document.documentElement.getAttribute("data-rs-issues") || "").split(",").filter(Boolean),
      payload,
      textLength: bodyText.length,
      text: bodyText.slice(0, 100),
      scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight,
      innerWidth,
      innerHeight,
      images: [...document.images].map((image) => ({ src: image.currentSrc?.slice(0, 80) || image.src.slice(0, 80), width: image.naturalWidth })),
    };
  });
  const suspect = ["fail", "suspect"].includes(metrics.health);
  let png = "";
  if (screenshots && suspect) {
    png = path.join(outDir, `${safe}.png`);
    await page.screenshot({ path: png, fullPage: false });
  }
  rows.push({
    id: item.id,
    name: item.name,
    packageId: item.packageId,
    template: item.templatePath,
    html: htmlFile,
    png,
    health: metrics.health,
    issueCodes: metrics.issueCodes,
    payload: metrics.payload,
    metrics: {
      textLength: metrics.textLength,
      text: metrics.text,
      scrollWidth: metrics.scrollWidth,
      scrollHeight: metrics.scrollHeight,
      innerWidth: metrics.innerWidth,
      innerHeight: metrics.innerHeight,
      images: metrics.images,
    },
  });
  if (!asJson) console.log(`${metrics.health.padEnd(7)} ${item.name} :: ${item.id}`);
}

await browser.close();

const statusSummary = {};
const issueSummary = {};
for (const row of rows) {
  statusSummary[row.health] = (statusSummary[row.health] || 0) + 1;
  for (const issue of row.payload?.issues || []) {
    issueSummary[issue.code] = (issueSummary[issue.code] || 0) + 1;
  }
}
const result = {
  recipesDir,
  mode: full ? "full" : "compact",
  total: rows.length,
  statusSummary,
  issueSummary,
  items: rows,
};
const outFile = reportPath ? path.resolve(reportPath) : path.join(".preview-audit", full ? "rendered-full.json" : "rendered.json");
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`, "utf8");
if (asJson) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log("");
  console.log(`rendered: ${rows.length} previews`);
  for (const [status, count] of Object.entries(statusSummary).sort((a, b) => b[1] - a[1])) {
    console.log(`${String(count).padStart(4)}  ${status}`);
  }
  console.log(`report: ${outFile}`);
}
