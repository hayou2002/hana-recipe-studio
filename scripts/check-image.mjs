import fs from "node:fs";
import { pathToFileURL } from "node:url";

const html = fs.readFileSync(".preview-audit/huahua-roaming_assets_letter.card.html.html", "utf8");
const match = html.match(/id="painting"[^>]*src="([^"]+)"/);
console.log("uri len", match?.[1]?.length, "prefix", match?.[1]?.slice(0, 40));
const pw = await import(pathToFileURL(process.env.PLAYWRIGHT_PATH).href);
const chromium = pw.default?.chromium || pw.chromium;
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_EXECUTABLE,
});
const page = await browser.newPage();
page.on("console", (message) => console.log("console", message.type(), message.text()));
page.on("pageerror", (error) => console.log("pageerror", error.message));
await page.setContent("<img id=x>");
const result = await page.evaluate(async (uri) => {
  const image = document.getElementById("x");
  return await new Promise((resolve) => {
    image.onload = () => resolve({ ok: true, nw: image.naturalWidth, nh: image.naturalHeight });
    image.onerror = (event) => resolve({ ok: false, type: event.type });
    image.src = uri;
  });
}, match?.[1] || "");
console.log(result);
await page.addInitScript(() => {
  const replaceChild = Node.prototype.replaceChild;
  Node.prototype.replaceChild = function (newNode, oldNode) {
    if (oldNode?.tagName === "IMG") {
      console.log("replace-img", oldNode.id, oldNode.complete, oldNode.naturalWidth);
    }
    return replaceChild.call(this, newNode, oldNode);
  };
  const decode = HTMLImageElement.prototype.decode;
  HTMLImageElement.prototype.decode = function () {
    return decode.call(this).catch((error) => {
      console.log("decode-fail", this.id, this.complete, this.naturalWidth, error.message);
      throw error;
    });
  };
});
await page.goto(
  "file:///D:/AI/OH-Workspace/projects/recipe-studio/.preview-audit/huahua-roaming_assets_letter.card.html.html",
);
console.log(
  await page.evaluate(() =>
    [...document.images].map((image) => ({
      id: image.id,
      len: image.src.length,
      complete: image.complete,
      naturalWidth: image.naturalWidth,
    })),
  ),
);
await browser.close();
