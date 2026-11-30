import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { scanRecipes } from "../lib/catalog.js";
import { buildPreview } from "../lib/preview.js";

const full = process.argv.includes("--full");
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
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_EXECUTABLE || undefined,
});
const context = await browser.newContext({
  viewport: { width: full ? 980 : 380, height: full ? 760 : 240 },
  deviceScaleFactor: 1,
});
const page = await context.newPage();
const rows = [];

for (const item of catalog.items) {
  if (!item.templatePath) continue;
  const preview = buildPreview(item, recipesDir, { repair: true, compact: !full });
  const safe = item.id.replace(/[^a-z0-9._-]+/gi, "_").slice(0, 120);
  const htmlFile = path.join(outDir, `${safe}.contrast.html`);
  fs.writeFileSync(htmlFile, preview.html, "utf8");
  await page.setViewportSize({ width: full ? 980 : 380, height: full ? 760 : 240 });
  await page.goto(`file:///${htmlFile.replace(/\\/g, "/")}`);
  await page.waitForTimeout(500);
  const result = await page.evaluate(() => {
    const parseColor = (value) => {
      const match = String(value || "").match(
        /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)$/i,
      );
      if (!match) return null;
      return {
        r: Number(match[1]),
        g: Number(match[2]),
        b: Number(match[3]),
        a: match[4] === undefined ? 1 : Number(match[4]),
      };
    };
    const composite = (foreground, background) => {
      const alpha = foreground.a + background.a * (1 - foreground.a);
      if (!alpha) return { r: 255, g: 255, b: 255, a: 1 };
      return {
        r: (foreground.r * foreground.a + background.r * background.a * (1 - foreground.a)) / alpha,
        g: (foreground.g * foreground.a + background.g * background.a * (1 - foreground.a)) / alpha,
        b: (foreground.b * foreground.a + background.b * background.a * (1 - foreground.a)) / alpha,
        a: alpha,
      };
    };
    const effectiveBackground = (element) => {
      const layers = [];
      let current = element;
      while (current && current.nodeType === Node.ELEMENT_NODE) {
        const style = getComputedStyle(current);
        if (style.backgroundImage && style.backgroundImage !== "none") layers.push(null);
        const color = parseColor(style.backgroundColor);
        if (color && color.a > 0.01) layers.push(color);
        if (color && color.a >= 0.99) break;
        current = current.parentElement;
      }
      if (layers.includes(null)) return null;
      let background = { r: 255, g: 255, b: 255, a: 1 };
      for (let i = layers.length - 1; i >= 0; i -= 1) background = composite(layers[i], background);
      return background;
    };
    const luminance = (color) => {
      const channel = (value) => {
        const normalized = value / 255;
        return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
    };
    const ratio = (a, b) => {
      const left = luminance(a);
      const right = luminance(b);
      return (Math.max(left, right) + 0.05) / (Math.min(left, right) + 0.05);
    };
    const samples = [];
    for (const element of document.body?.querySelectorAll("*") || []) {
      if (element.closest("svg, canvas, img, video, iframe")) continue;
      const text = Array.from(element.childNodes)
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      if (!text) continue;
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) < 0.2) continue;
      if (style.mixBlendMode && style.mixBlendMode !== "normal") continue;
      const foreground = parseColor(style.color);
      const background = effectiveBackground(element);
      if (!foreground || !background || foreground.a < 0.2) continue;
      const measured = ratio(composite(foreground, background), background);
      if (measured >= 3) continue;
      samples.push({
        text: text.slice(0, 34),
        color: style.color,
        background: `rgb(${Math.round(background.r)}, ${Math.round(background.g)}, ${Math.round(background.b)})`,
        ratio: Number(measured.toFixed(2)),
        fontSize: style.fontSize,
      });
    }
    return samples.slice(0, 8);
  });
  if (result.length) rows.push({ id: item.id, name: item.name, samples: result });
}

await browser.close();
const outFile = path.join(outDir, full ? "contrast-full.json" : "contrast.json");
fs.writeFileSync(outFile, JSON.stringify(rows, null, 2), "utf8");
console.log(`${rows.length} recipes with low-contrast text`);
console.log(outFile);
for (const row of rows) {
  console.log(`- ${row.name} :: ${row.id}`);
  for (const sample of row.samples) {
    console.log(`  ${sample.ratio} ${sample.color} on ${sample.background} :: ${sample.text}`);
  }
}
