import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { scanRecipes } from "../lib/catalog.js";
import { buildPreview } from "../lib/preview.js";

const args = process.argv.slice(2);
const ids = args.filter((arg) => !arg.startsWith("--"));
const full = args.includes("--full");
const recipesDir = path.resolve(
  process.env.HANA_RECIPES_DIR || path.join(os.homedir(), ".hanako", "recipes"),
);
const outDir = path.resolve(".preview-audit");
fs.mkdirSync(outDir, { recursive: true });

const playwrightPath = process.env.PLAYWRIGHT_PATH
  ? pathToFileURL(path.resolve(process.env.PLAYWRIGHT_PATH)).href
  : "playwright";
const playwright = await import(playwrightPath);
const chromium = playwright.chromium || playwright.default?.chromium;

const catalog = scanRecipes(recipesDir);
const items = ids.length
  ? catalog.items.filter((item) => ids.some((id) => item.id.includes(id)))
  : catalog.items;

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_EXECUTABLE || undefined,
});
const context = await browser.newContext({
  viewport: { width: full ? 980 : 380, height: full ? 760 : 240 },
  deviceScaleFactor: 1,
});
const page = await context.newPage();

for (const item of items) {
  const preview = buildPreview(item, recipesDir, { repair: true, compact: !full });
  const safe = item.id.replace(/[^a-z0-9._-]+/gi, "_").slice(0, 120);
  const htmlFile = path.join(outDir, `${safe}.html`);
  const pngFile = path.join(outDir, `${safe}.png`);
  fs.writeFileSync(htmlFile, preview.html, "utf8");
  await page.setViewportSize({ width: full ? 980 : 380, height: full ? 760 : 240 });
  await page.goto(`file:///${htmlFile.replace(/\\/g, "/")}`);
  await page.waitForTimeout(700);
  const metrics = await page.evaluate(() => {
    const body = document.body;
    const text = (body?.innerText || "").replace(/\s+/g, " ").trim();
    const candidates = Array.from(body?.querySelectorAll("*") || []);
    let visible = 0;
    for (const node of candidates) {
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
      if (rect.width < 1 || rect.height < 1) continue;
      if (rect.bottom < 0 || rect.top > innerHeight * 2) continue;
      visible += 1;
    }
    return {
      textLength: text.length,
      text: text.slice(0, 120),
      visible,
      scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight,
      innerWidth,
      innerHeight,
    };
  });
  await page.screenshot({ path: pngFile, fullPage: false });
  console.log(JSON.stringify({ id: item.id, name: item.name, html: htmlFile, png: pngFile, ...metrics }));
}

await browser.close();
