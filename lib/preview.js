import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { classifyPreview, embedPreviewHealth } from "./preview-health.js";

const MAX_INLINE_TEXT = 600 * 1024;
const MAX_INLINE_IMAGE = 2.5 * 1024 * 1024;
const MAX_INLINE_TOTAL = 8 * 1024 * 1024;
const COMPACT_IMAGE = 760 * 1024;
const COMPACT_TOTAL = 1400 * 1024;

const SCHEMATIC_LABELS = {
  "交互卡片": ["可操作区", "输入 / 状态", "反馈动作"],
  "对比与决策": ["方案 A", "方案 B", "选择依据"],
  "数据与报告": ["关键指标", "趋势 / 分布", "结论摘要"],
  "流程与指引": ["起点", "关键步骤", "完成状态"],
  "架构与流程": ["系统边界", "节点与连线", "数据流"],
  "资料与凭证": ["标题信息", "主体内容", "来源与备注"],
  "版式与构图": ["主视觉", "标题层级", "内容网格"],
  "配色与风格": ["主题色", "材质与层次", "字体气质"],
  "图像与插画": ["画面主体", "色彩与质感", "辅助元素"],
  "其他": ["标题", "主要内容", "补充信息"],
};

const MIME = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function attr(tag, name) {
  const match = String(tag).match(new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return match ? (match[2] ?? match[3] ?? match[4] ?? "") : "";
}

function clip(value, max = 500) {
  const text = String(value ?? "");
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

function safeResolve(baseDir, ref) {
  const clean = String(ref || "").split(/[?#]/, 1)[0];
  if (!clean || clean.startsWith("/") || clean.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(clean) || /^(?:data|blob|https?|mailto|tel|javascript):/i.test(clean)) return null;
  const candidates = [
    path.resolve(baseDir, clean),
    path.resolve(baseDir, "..", clean),
  ];
  return candidates.find((file) => fs.existsSync(file)) || candidates[0];
}

function dataUri(file, ctx) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return "";
  }
  const ext = path.extname(file).toLowerCase();
  const mime = MIME[ext];
  if (!mime) return "";
  const isImage = mime.startsWith("image/");
  const limit = isImage ? (ctx.compact ? COMPACT_IMAGE : MAX_INLINE_IMAGE) : MAX_INLINE_TEXT;
  const totalLimit = ctx.compact ? COMPACT_TOTAL : MAX_INLINE_TOTAL;
  if (stat.size > limit || ctx.bytes + stat.size > totalLimit) return "";
  return `data:${mime};base64,${fs.readFileSync(file).toString("base64")}`;
}

function collectAssetUris(source, baseDir, ctx, renderedHtml = "") {
  const assets = {};
  const refs = new Set();
  const pattern = /(?:https?:\/\/|\/\/|data:|blob:|#|%23)[^"'`\s)]*|(?:\.{0,2}\/)?[^"'`\s()]+\.(?:png|jpe?g|webp|gif|svg)(?:\?[^"'`\s)]*)?/gi;
  for (const match of String(source || "").matchAll(pattern)) {
    const raw = match[0];
    if (!raw || /^(?:https?:\/\/|\/\/|data:|blob:|#|%23)/i.test(raw)) continue;
    refs.add(raw);
  }
  for (const raw of refs) {
    const clean = raw.split(/[?#]/, 1)[0].replace(/^\.\//, "");
    if (!clean || /^(?:https?:\/\/|\/\/|data:|blob:)/i.test(clean)) continue;
    const file = safeResolve(baseDir, clean);
    if (!file || !fs.existsSync(file)) continue;
    const uri = dataUri(file, ctx);
    if (!uri || renderedHtml.includes(uri)) continue;
    assets[clean] = uri;
  }
  return assets;
}

function placeholderSvg(label = "素材未随包提供") {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><rect width="640" height="360" fill="#EFEAE0"/><path d="M170 220l95-110 72 82 52-55 82 83H170Z" fill="#C8CFC6"/><circle cx="430" cy="122" r="27" fill="#D9A441" opacity=".7"/><text x="320" y="302" text-anchor="middle" font-family="Segoe UI,sans-serif" font-size="18" fill="#7B766B">${escapeHtml(label)}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function inlineCssUrls(css, cssDir, ctx) {
  return String(css || "").replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi, (whole, _quote, ref) => {
    const value = String(ref || "").trim();
    if (!value || /^(?:data|blob|https?|#|%23)/i.test(value)) return whole;
    const file = safeResolve(cssDir, value);
    if (!file) return whole;
    if (!fs.existsSync(file)) {
      if (ctx.repair) ctx.issues.push({ kind: "missing-asset", message: `缺少素材:${clip(value, 160)}` });
      return whole;
    }
    const uri = dataUri(file, ctx);
    if (!uri) return whole;
    ctx.bytes += Buffer.byteLength(uri);
    return `url("${uri}")`;
  });
}

function rewriteTagResources(html, templateDir, ctx) {
  let out = String(html || "");

  out = out.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (whole, attrs, css) => {
    if (/\bdata-recipe-studio-/.test(attrs) || /\bdata-recipe-asset\b/.test(attrs)) return whole;
    if (!/url\(\s*["']?[^"')]+["']?\s*\)/i.test(css)) return whole;
    const resolved = inlineCssUrls(css, templateDir, ctx);
    if (resolved === css) return whole;
    ctx.bytes += Buffer.byteLength(resolved);
    return `<style${attrs}>${resolved.replace(/<\/style/gi, "<\\/style")}</style>`;
  });

  out = out.replace(/<link\b[^>]*>/gi, (tag) => {
    const rel = attr(tag, "rel");
    const href = attr(tag, "href");
    if (!/stylesheet/i.test(rel) || !href || /^(?:data|https?):/i.test(href)) return tag;
    const file = safeResolve(templateDir, href);
    if (!file) return tag;
    if (!fs.existsSync(file)) {
      ctx.issues.push({ kind: "missing-asset", message: `缺少样式:${clip(href, 160)}` });
      return ctx.repair ? "" : tag;
    }
    const css = fs.readFileSync(file, "utf8");
    const resolved = inlineCssUrls(css, path.dirname(file), ctx);
    ctx.bytes += Buffer.byteLength(resolved);
    return `<style data-recipe-asset="${escapeHtml(href)}">${resolved.replace(/<\/style/gi, "<\\/style")}</style>`;
  });

  out = out.replace(/<script\b([^>]*)\bsrc\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))([^>]*)>([\s\S]*?)<\/script>/gi, (tag, pre, _quoted, dq, sq, bare, post, inline) => {
    const src = dq ?? sq ?? bare ?? "";
    if (!src || /^(?:data|https?):/i.test(src)) return tag;
    const file = safeResolve(templateDir, src);
    if (!file) return tag;
    if (!fs.existsSync(file)) {
      ctx.issues.push({ kind: "missing-asset", message: `缺少脚本:${clip(src, 160)}` });
      return ctx.repair ? "" : tag;
    }
    const code = fs.readFileSync(file, "utf8");
    ctx.bytes += Buffer.byteLength(code);
    const keepAttrs = `${pre}${post}`.replace(/\s+src\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i, "");
    return `<script${keepAttrs}>${code.replace(/<\/script/gi, "<\\/script")}${inline || ""}</script>`;
  });

  out = out.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = attr(tag, "src");
    if (!src || /^(?:data|blob|https?):/i.test(src)) return tag;
    const file = safeResolve(templateDir, src);
    if (file && fs.existsSync(file)) {
      if (ctx.compact) {
        try {
          if (fs.statSync(file).size > COMPACT_IMAGE) {
            return tag.replace(src, placeholderSvg("缩略预览已省略大图"));
          }
        } catch {
          // fall through to the normal inline path
        }
      }
      const uri = dataUri(file, ctx);
      if (uri) {
        ctx.bytes += Buffer.byteLength(uri);
        return tag.replace(src, uri);
      }
      return tag;
    }
    ctx.issues.push({ kind: "missing-asset", message: `缺少图片:${clip(src, 160)}` });
    if (!ctx.repair) return tag;
    return tag.replace(src, placeholderSvg());
  });

  return out;
}

function fillPlaceholders(html, item) {
  const demo = {
    title: item.name || "配方预览",
    name: item.name || "配方预览",
    subtitle: item.description || "配方工坊 · 预览",
    description: item.description || "这是一段用于预览版式与留白的示例内容。",
    body: "这是一段用于预览版式与留白的示例内容。",
    heading: item.name || "示例标题",
    text: "这是一段示例内容。",
    footer: "Recipe Studio",
    label: "示例",
  };
  return String(html || "").replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_whole, key) => {
    return escapeHtml(demo[key] ?? "示例");
  });
}

function sampleStateValue(key, item) {
  const name = item.name || item.originalName || "配方预览";
  const normalized = String(key || "").toLowerCase();
  if (/title|name|heading|subject/.test(normalized)) return name;
  if (/subtitle|description|summary|lead/.test(normalized)) return item.description || "这是一段用于预览版式与留白的示例内容。";
  if (/body|text|content|note|paragraph/.test(normalized)) return "这是一段用于预览版式与留白的示例内容。";
  if (/date|time|updated|published/.test(normalized)) return "2026.11.30";
  if (/number|no$|serial|code|id$/.test(normalized)) return "NO.001";
  if (/author|signer|from|owner/.test(normalized)) return "配方工坊";
  if (/to$|recipient|receiver/.test(normalized)) return "示例收件人";
  if (/label|tag|category|type/.test(normalized)) return item.category || "示例";
  return "示例";
}

function fillCardState(html, item) {
  return String(html || "").replace(/<script\b([^>]*\bdata-card-state\b[^>]*)>([\s\S]*?)<\/script>/gi, (whole, attrs, body) => {
    let value;
    try {
      value = JSON.parse(body);
    } catch {
      return whole;
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return whole;
    let changed = false;
    for (const [key, entry] of Object.entries(value)) {
      if (typeof entry === "string" && !entry.trim()) {
        value[key] = sampleStateValue(key, item);
        changed = true;
      }
    }
    if (!changed) return whole;
    const json = JSON.stringify(value).replace(/<\/script/gi, "<\\/script");
    return `<script${attrs}>${json}</script>`;
  });
}

function jsonForScript(value) {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

function hashNumber(value) {
  return crypto.createHash("sha1").update(String(value || "")).digest().readUInt16BE(0);
}

function categoryPalette(item) {
  const presets = {
    "交互卡片": ["#2F5D50", "#E8F0EA", "#F7FAF7"],
    "对比与决策": ["#9A5A24", "#F5E9DC", "#FFF9F1"],
    "数据与报告": ["#315F86", "#E5EEF6", "#F8FBFD"],
    "流程与指引": ["#39705F", "#E6F0EA", "#F7FBF8"],
    "架构与流程": ["#3F5A72", "#E7EDF3", "#F8FAFC"],
    "资料与凭证": ["#66563D", "#EEE9DF", "#FCFAF5"],
    "版式与构图": ["#44413A", "#ECE8DE", "#FBFAF6"],
    "配色与风格": ["#6C4B8A", "#EFE8F4", "#FBF8FD"],
    "图像与插画": ["#8A4E68", "#F2E7EC", "#FCF8FA"],
    "其他": ["#5B625E", "#ECEFEB", "#FAFBF9"],
  };
  const values = presets[item.category] || presets["其他"];
  return { accent: values[0], soft: values[1], paper: values[2] };
}

function schematicLabels(item) {
  return SCHEMATIC_LABELS[item.category] || SCHEMATIC_LABELS["其他"];
}

function schematicFlags(item) {
  const fields = [...(item.requiredFields || []), ...(item.fields || [])].join(" ").toLowerCase();
  return {
    image: /image|hero|cover|photo|avatar|picture|poster|visual|media|thumbnail/.test(fields),
    chart: /chart|metric|kpi|bar|score|value|data|number|progress|stat/.test(fields),
    form: /input|answer|toggle|select|choice|action|submit|button|control|question/.test(fields),
    list: /item|row|question|section|column|line|queue|event|step|frame|cell|station|group/.test(fields),
  };
}

function firstLocalImage(html, templateDir, ctx) {
  const match = String(html || "").match(/<img\b[^>]*\bsrc\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i);
  if (!match) return "";
  const ref = match[2] ?? match[3] ?? match[4] ?? "";
  if (!ref || /^(?:data|blob|https?):/i.test(ref)) return "";
  const file = safeResolve(templateDir, ref);
  if (!file || !fs.existsSync(file)) return "";
  try {
    if (fs.statSync(file).size > COMPACT_IMAGE) return "";
  } catch {
    return "";
  }
  const uri = dataUri(file, ctx);
  if (uri) ctx.bytes += Buffer.byteLength(uri);
  return uri;
}

export function buildSchematic(item, templateHtml = "", templateDir = "", options = {}) {
  const compact = options.compact === true;
  const repair = options.repair !== false;
  const ctx = { repair, issues: [], bytes: 0, compact };
  const palette = categoryPalette(item);
  const labels = schematicLabels(item);
  const flags = schematicFlags(item);
  const image = firstLocalImage(templateHtml, templateDir, ctx);
  const fields = Array.from(new Set([...(item.requiredFields || []), ...(item.fields || [])]))
    .filter(Boolean)
    .slice(0, 8);
  const name = escapeHtml(item.name || item.originalName || "配方示意");
  const description = escapeHtml(item.description || "按配方字段与用途生成的轻量结构示意。");
  const category = escapeHtml(item.category || "其他");

  let canvas = "";
  if (flags.chart) {
    canvas += `<section class="rs-diagram" aria-label="数据示意"><div class="rs-bars"><i style="--h:34%"></i><i style="--h:58%"></i><i style="--h:44%"></i><i style="--h:76%"></i><i style="--h:62%"></i></div><div class="rs-caption"><span>${escapeHtml(labels[0])}</span><span>${escapeHtml(labels[1])}</span></div></section>`;
  } else {
    canvas += `<section class="rs-diagram${image ? " has-image" : ""}" aria-label="画面示意">${image ? `<img src="${image}" alt="">` : `<div class="rs-landscape"><i></i><i></i><i></i><b></b></div>`}<div class="rs-caption"><span>${escapeHtml(labels[0])}</span><span>${escapeHtml(labels[2])}</span></div></section>`;
  }

  let blocks = "";
  if (flags.list) {
    blocks += `<div class="rs-list"><div class="rs-list-head"><span></span><b></b></div>${[0, 1, 2].map((index) => `<div class="rs-list-row"><i>${String(index + 1).padStart(2, "0")}</i><span style="--w:${72 - index * 9}%"></span><em></em></div>`).join("")}</div>`;
  } else {
    blocks += `<div class="rs-copy"><span style="--w:88%"></span><span style="--w:74%"></span><span style="--w:82%"></span><span style="--w:56%"></span></div>`;
  }
  if (flags.form) {
    blocks += `<div class="rs-controls"><span></span><span></span><button type="button" tabindex="-1">${escapeHtml(labels[2])}</button></div>`;
  }

  const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
  :root{--rs-ink:#2c302d;--rs-sub:#66706a;--rs-line:rgba(44,48,45,.13);--rs-accent:${palette.accent};--rs-soft:${palette.soft};--rs-paper:${palette.paper}}
  *{box-sizing:border-box}
  html,body{min-height:100%;margin:0;background:var(--rs-paper);color:var(--rs-ink);font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif}
  body{padding:clamp(14px,4vw,28px);display:grid;place-items:center}
  .rs-schematic{width:min(100%,760px);overflow:hidden;border:1px solid var(--rs-line);border-radius:16px;background:color-mix(in srgb,var(--rs-paper) 92%,#fff);box-shadow:0 12px 34px rgba(44,39,30,.08)}
  .rs-head{padding:clamp(16px,3vw,26px) clamp(16px,3vw,26px) 12px;border-bottom:1px solid var(--rs-line)}
  .rs-eyebrow{display:flex;align-items:center;gap:8px;color:var(--rs-accent);font:10px/1.4 "Courier New",monospace;letter-spacing:.16em;text-transform:uppercase}
  .rs-eyebrow::before{content:"";width:18px;height:1px;background:currentColor;opacity:.55}
  h1{margin:9px 0 6px;font:600 clamp(20px,4.4vw,31px)/1.2 Georgia,"Songti SC",serif;letter-spacing:-.01em}
  .rs-desc{max-width:48em;margin:0;color:var(--rs-sub);font-size:clamp(11px,2.2vw,13.5px);line-height:1.65}
  .rs-badge{display:inline-flex;margin-top:10px;padding:2px 8px;border:1px solid color-mix(in srgb,var(--rs-accent) 24%,var(--rs-line));border-radius:999px;color:var(--rs-accent);background:var(--rs-soft);font-size:10px}
  .rs-body{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,.9fr);gap:12px;padding:14px clamp(16px,3vw,26px) 16px}
  .rs-diagram{position:relative;min-height:150px;overflow:hidden;border:1px solid var(--rs-line);border-radius:11px;background:linear-gradient(135deg,var(--rs-soft),color-mix(in srgb,var(--rs-paper) 82%,#fff))}
  .rs-diagram img{display:block;width:100%;height:100%;min-height:150px;object-fit:cover;opacity:.88}
  .rs-landscape{position:absolute;inset:0;background:linear-gradient(150deg,color-mix(in srgb,var(--rs-accent) 12%,transparent),transparent 65%)}
  .rs-landscape i{position:absolute;bottom:34px;width:42%;height:56%;background:color-mix(in srgb,var(--rs-accent) 20%,#fff);clip-path:polygon(50% 0,100% 100%,0 100%)}
  .rs-landscape i:nth-child(1){left:8%}
  .rs-landscape i:nth-child(2){left:37%;bottom:24px;width:50%;height:64%;opacity:.85}
  .rs-landscape i:nth-child(3){right:4%;width:34%;height:45%;opacity:.6}
  .rs-landscape b{position:absolute;top:24px;right:22px;width:28px;height:28px;border-radius:50%;background:#D9A441;opacity:.75}
  .rs-caption{position:absolute;right:10px;bottom:9px;left:10px;display:flex;justify-content:space-between;gap:8px;color:color-mix(in srgb,var(--rs-ink) 72%,transparent);font-size:9px;letter-spacing:.04em}
  .rs-caption span{padding:2px 6px;border-radius:999px;background:color-mix(in srgb,var(--rs-paper) 78%,transparent);backdrop-filter:blur(4px)}
  .rs-bars{display:flex;height:150px;align-items:flex-end;gap:7%;padding:22px 18px 28px}
  .rs-bars i{flex:1;height:var(--h);border-radius:6px 6px 2px 2px;background:linear-gradient(180deg,var(--rs-accent),color-mix(in srgb,var(--rs-accent) 38%,#fff));opacity:.82}
  .rs-side{display:flex;min-width:0;flex-direction:column;gap:10px}
  .rs-copy{display:flex;flex:1;flex-direction:column;justify-content:center;gap:9px;padding:16px;border:1px solid var(--rs-line);border-radius:11px;background:color-mix(in srgb,var(--rs-paper) 72%,#fff)}
  .rs-copy span{display:block;width:var(--w);height:7px;border-radius:99px;background:color-mix(in srgb,var(--rs-ink) 12%,transparent)}
  .rs-copy span:first-child{height:11px;background:color-mix(in srgb,var(--rs-ink) 22%,transparent)}
  .rs-list{border:1px solid var(--rs-line);border-radius:11px;background:color-mix(in srgb,var(--rs-paper) 72%,#fff);overflow:hidden}
  .rs-list-head{display:flex;align-items:center;justify-content:space-between;padding:9px 11px;border-bottom:1px solid var(--rs-line)}
  .rs-list-head span{width:36%;height:8px;border-radius:99px;background:color-mix(in srgb,var(--rs-ink) 24%,transparent)}
  .rs-list-head b{width:12%;height:6px;border-radius:99px;background:var(--rs-soft)}
  .rs-list-row{display:grid;grid-template-columns:24px minmax(0,1fr) 10px;align-items:center;gap:8px;padding:9px 11px;border-top:1px solid color-mix(in srgb,var(--rs-line) 70%,transparent)}
  .rs-list-row:first-of-type{border-top:0}
  .rs-list-row i{color:var(--rs-accent);font:9px/1 "Courier New",monospace;font-style:normal}
  .rs-list-row span{display:block;width:var(--w);height:7px;border-radius:99px;background:color-mix(in srgb,var(--rs-ink) 14%,transparent)}
  .rs-list-row em{width:7px;height:7px;border-radius:50%;background:var(--rs-accent);opacity:.55}
  .rs-controls{display:flex;flex-wrap:wrap;gap:6px}
  .rs-controls span{width:52px;height:9px;border-radius:99px;background:color-mix(in srgb,var(--rs-ink) 11%,transparent)}
  .rs-controls button{min-height:26px;margin-left:auto;padding:0 11px;border:0;border-radius:7px;color:var(--rs-paper);background:var(--rs-accent);font:inherit;font-size:9.5px}
  .rs-foot{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:9px clamp(16px,3vw,26px) 12px;border-top:1px solid var(--rs-line);color:var(--rs-sub);font-size:9.5px}
  .rs-foot b{font-weight:500;color:var(--rs-accent)}
  .rs-field{padding:2px 6px;border-radius:5px;background:var(--rs-soft);font-family:var(--vi-mono,"Cascadia Mono",Consolas,monospace);font-size:8.5px}
  @media(max-width:560px){.rs-body{grid-template-columns:1fr}.rs-diagram{min-height:118px}.rs-diagram img{min-height:118px}.rs-bars{height:118px}.rs-side{gap:7px}}
  @media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
  </style></head><body><main class="rs-schematic">
  <header class="rs-head"><div class="rs-eyebrow">Recipe structure · 示意</div><h1>${name}</h1><p class="rs-desc">${description}</p><span class="rs-badge">${category}</span></header>
  <div class="rs-body"><div class="rs-side">${canvas}</div><div class="rs-side">${blocks}</div></div>
  <footer class="rs-foot"><b>按字段规则生成</b><span>不是原模板渲染</span>${fields.map((field) => `<span class="rs-field">${escapeHtml(field)}</span>`).join("")}</footer>
  </main></body></html>`;
  return { html, bytes: ctx.bytes };
}

function stateSnapshot(html) {
  const match = String(html || "").match(/<script[^>]*\bdata-card-state\b[^>]*>([\s\S]*?)<\/script>/i);
  if (!match) return null;
  try {
    const value = JSON.parse(match[1]);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function looksLikeEmptyBlueprint(html, templateHtml) {
  const state = stateSnapshot(html);
  const text = visibleText(html);
  if (state) {
    const arrays = Object.values(state).filter(Array.isArray);
    if (arrays.length && arrays.every((entry) => entry.length === 0) && text.length < 32) return true;
    return false;
  }
  return /window\.card\.data|api\.data|\.data\.get\s*\(/.test(templateHtml) && text.length < 70;
}

function visibleText(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function previewRuntime(item, options = {}) {
  const compact = options.compact === true;
  const repair = options.repair !== false;
  const config = {
    repair,
    compact,
    name: item.name || item.originalName || "配方",
    description: item.description || "",
    category: item.category || "其他",
    fields: Array.from(new Set([...(item.requiredFields || []), ...(item.fields || [])])).slice(0, 10),
    assets: options.assets || {},
  };
  return `<style data-recipe-studio-preview>
  :root{
    --bg:#fffdfa;--bg-card:#fffdfa;--text:#2c302d;--text-light:#58615b;--text-muted:#747b73;
    --border:#d8dcd4;--accent:#557477;--accent-hover:#4b676a;--accent-light:#edf2ee;
    --sidebar-bg:#eef0e9;--overlay-subtle:rgba(44,48,45,.055);--radius-card:10px;--control-radius:9px;
    --hana-bg-card:#fffdfa;--hana-text:#2c302d;--hana-text-light:#58615b;--hana-text-muted:#747b73;
    --hana-border:#d8dcd4;--hana-accent:#557477;--hana-accent-hover:#4b676a;--hana-accent-light:#edf2ee;
    --hana-sidebar-bg:#eef0e9;--hana-font-ui:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;
    --hana-font-serif:Georgia,"Songti SC","Noto Serif SC",serif;--font-ui:var(--hana-font-ui);--font-serif:var(--hana-font-serif);
    --corner-radius-scale:1;--hana-corner-radius-scale:1;--hana-data-1:#416F98;--hana-data-2:#A86F35;
    --hana-data-3:#3C7E78;--hana-data-4:#8A6593;--hana-data-5:#B45F50;--hana-data-6:#6D7843;
  }
  html{background:var(--bg);max-width:100%;scrollbar-width:none;-ms-overflow-style:none}
  body{overflow-x:hidden;scrollbar-width:none;-ms-overflow-style:none}
  *{scrollbar-width:none}
  html::-webkit-scrollbar,body::-webkit-scrollbar,*::-webkit-scrollbar{width:0!important;height:0!important;display:none!important}
  html body .hs-page a.hs-button{color:var(--hs-ink)}
  html body .hs-page a.hs-button--primary{color:var(--hs-bg)}
  html body .hs-page a.hs-button--quiet{color:var(--hs-accent)}
  [data-recipe-studio-empty]{margin:18px;padding:24px 18px;border:1px dashed rgba(60,54,44,.24);border-radius:12px;color:#6f6a61;font:13px/1.6 "Segoe UI","Microsoft YaHei",sans-serif;text-align:center}
  </style>
  <script data-recipe-studio-runtime>(function(){
    var config=${jsonForScript(config)};
    var cachedState=null;
    var runtimeIssues=[];
    var runtimeUnverified=[];
    function selectorFor(element){
      if(!element||!element.tagName)return '';
      if(element.id)return '#'+element.id;
      var parts=[],current=element;
      while(current&&current.nodeType===Node.ELEMENT_NODE&&parts.length<4){
        var name=current.tagName.toLowerCase();
        var parent=current.parentElement;
        if(parent){
          var siblings=[];
          for(var i=0;i<parent.children.length;i++)if(parent.children[i].tagName===current.tagName)siblings.push(parent.children[i]);
          if(siblings.length>1)name+=':nth-of-type('+(siblings.indexOf(current)+1)+')';
        }
        parts.unshift(name);
        current=parent;
      }
      return parts.join(' > ');
    }
    function healthIssue(code,details){
      var entry={code:code,source:'runtime',resolved:false,severity:'warn',confidence:'high'};
      details=details||{};
      for(var key in details)entry[key]=details[key];
      runtimeIssues.push(entry);
    }
    function healthUnverified(code,details){
      var entry={code:code,source:'runtime',resolved:false,severity:'info',confidence:'low'};
      details=details||{};
      for(var key in details)entry[key]=details[key];
      runtimeUnverified.push(entry);
    }
    function isBenignRuntimeError(message){
      var text=String(message||'');
      return /ResizeObserver loop/i.test(text)||/^Script error\\.?$/i.test(text);
    }
    function staticHealth(){
      var node=document.querySelector('script[type="application/json"][data-recipe-studio-health]');
      if(!node)return {issues:[]};
      try{return JSON.parse(node.textContent||'{}')||{issues:[]};}catch(_){return {issues:[]};}
    }
    function publishHealth(){
      var base=staticHealth();
      var merged=(base.issues||[]).concat(runtimeIssues);
      var issues=[],seen={};
      for(var i=0;i<merged.length;i++){
        var item=merged[i];
        if(!item)continue;
        var key=item.code+'|'+(item.selector||'')+'|'+(item.evidence||'')+'|'+(item.resolved===true?'r':'o');
        if(seen[key])continue;
        seen[key]=1;issues.push(item);
      }
      var open=issues.filter(function(entry){return entry&&entry.resolved!==true&&entry.severity!=='info';});
      var fixes=issues.filter(function(entry){return entry&&entry.resolved===true;});
      var status=open.some(function(entry){return entry.severity==='error';})?'fail':open.length?'suspect':fixes.length?'fixed':'pass';
      var payload={version:1,stage:'runtime',status:status,issues:issues,unverified:runtimeUnverified};
      var node=document.querySelector('script[type="application/json"][data-recipe-studio-health]');
      if(!node){node=document.createElement('script');node.type='application/json';node.setAttribute('data-recipe-studio-health','');document.head.appendChild(node);}
      node.textContent=JSON.stringify(payload).replace(/</g,'\\\\u003c');
      document.documentElement.setAttribute('data-rs-health',status);
      document.documentElement.setAttribute('data-rs-issues',Array.from(new Set(issues.map(function(entry){return entry.code;}))).join(','));
    }
    window.addEventListener('error',function(event){
      if(!event||(!event.error&&!event.message))return;
      var message=String(event.message||event.error&&event.error.message||'脚本报错');
      if(isBenignRuntimeError(message))return;
      healthIssue('runtime.script-error',{evidence:message.slice(0,180)});
    });
    window.addEventListener('unhandledrejection',function(event){
      var message=String(event&&event.reason&&event.reason.message||event&&event.reason||'未处理的 Promise 拒绝');
      if(isBenignRuntimeError(message))return;
      healthIssue('runtime.script-error',{evidence:message.slice(0,180)});
    });
    function getState(){
      if(cachedState)return cachedState;
      try{var node=document.querySelector('script[type="application/json"][data-card-state]');if(node)cachedState=JSON.parse(node.textContent||'');}catch(_){}
      if(!cachedState||typeof cachedState!=='object'||Array.isArray(cachedState))cachedState={};
      return cachedState;
    }
    function reply(result){return Promise.resolve({ok:true,result:result});}
    function fail(message){return Promise.reject(new Error(message));}
    function dataForCard(){
      var state=getState();
      if(state.model&&typeof state.model==='object')return state.model;
      if(state.data&&typeof state.data==='object')return state.data;
      if(state.board&&typeof state.board==='object')return state.board;
      return state;
    }
    var api={
      capabilities:function(){return reply({capabilities:{state:'available',invoke:'local_fallback',emit:'available',request:'unavailable',track:{status:'available'},'data.get':{status:'available'},'data.set':{status:'available'}}});},
      state:{
        get:function(key){var state=getState();var value=key?state[key]:state;return reply({state:state,value:value,key:key||null});},
        set:function(){return reply({});}
      },
      data:{
        get:function(){return reply({data:dataForCard()});},
        set:function(){return reply({});},
        onChange:function(){return function(){};}
      },
      invoke:function(){return fail('预览模式不调用工具');},
      emit:function(){return reply({});},
      request:function(){return fail('预览模式不联网');},
      track:function(){return reply({});}
    };
    try{window.card=api;}catch(_){Object.defineProperty(window,'card',{value:api,configurable:true});}
    function fillInputs(){
      var state=getState();
      var list=document.querySelectorAll('[data-persist], input[id], textarea[id]');
      for(var i=0;i<list.length;i++){
        var el=list[i];if(!el||!('value' in el)||String(el.value||'').trim())continue;
        var key=el.getAttribute('data-persist')||el.id||el.getAttribute('name')||'';
        key=key.replace(/^.*__/,'').replace(/^(note|todo|card|input|edit)[-_]/i,'');
        if(!key||!(key in state))continue;
        var value=state[key];
        if(typeof value==='string')el.value=value;
        else if(typeof value==='number'||typeof value==='boolean')el.value=String(value);
      }
    }
    function fixImages(){
      if(!config.repair)return;
      var images=document.images||[];
      for(var i=0;i<images.length;i++){
        (function(img){
          if(img.getAttribute('data-recipe-studio-fixed')==='1')return;
          rewriteImageSrc(img);
          var settled=false;
          function replace(){
            if(settled||!img.parentNode)return;
            settled=true;
            if(!img.parentNode)return;
            healthIssue('asset.missing-image',{resolved:true,autoFix:'placeholder',selector:selectorFor(img),evidence:(img.getAttribute('src')||img.getAttribute('alt')||'图片素材').slice(0,160)});
            var box=document.createElement('div');box.setAttribute('data-recipe-studio-empty','');
            box.textContent=img.getAttribute('alt')||'素材未随包提供';
            img.parentNode.replaceChild(box,img);
          }
          function loaded(){settled=true;}
          img.addEventListener('load',loaded,{once:true});
          img.addEventListener('error',replace,{once:true});
          if(img.complete){
            if(img.naturalWidth>0)loaded();
            else if(img.decode)img.decode().then(loaded,replace).catch(replace);
            else window.setTimeout(function(){if(!img.naturalWidth)replace();},600);
          }
          img.setAttribute('data-recipe-studio-fixed','1');
        })(images[i]);
      }
    }
    function assetUri(src){
      var clean=String(src||'').split(/[?#]/,1)[0].replace(/^\\.\\//,'');
      var name=clean.split('/').pop();
      var assets=config.assets||{};
      var exact=assets[clean]||assets['./'+clean];
      if(exact)return exact;
      var found='';
      for(var key in assets){
        if(key===name||key.slice(-(name.length+1))==='/'+name){
          if(found&&found!==assets[key])return '';
          found=assets[key];
        }
      }
      return found;
    }
    function rewriteImageSrc(img){
      var src=img.getAttribute('src')||'';
      if(!src||/^(?:data:|blob:|https?:|file:)/i.test(src))return false;
      var uri=assetUri(src);
      if(!uri)return false;
      img.setAttribute('src',uri);
      return true;
    }
    function parseColor(value){
      var match=String(value||'').match(/^rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)(?:[,\\s/]+([\\d.]+))?\\s*\\)$/i);
      if(!match)return null;
      return {r:Number(match[1]),g:Number(match[2]),b:Number(match[3]),a:match[4]===undefined?1:Number(match[4])};
    }
    function compositeColor(foreground,background){
      var alpha=foreground.a+background.a*(1-foreground.a);
      if(!alpha)return {r:255,g:255,b:255,a:1};
      return {
        r:(foreground.r*foreground.a+background.r*background.a*(1-foreground.a))/alpha,
        g:(foreground.g*foreground.a+background.g*background.a*(1-foreground.a))/alpha,
        b:(foreground.b*foreground.a+background.b*background.a*(1-foreground.a))/alpha,
        a:alpha
      };
    }
    function colorLuminance(color){
      function channel(value){var normalized=value/255;return normalized<=.03928?normalized/12.92:Math.pow((normalized+.055)/1.055,2.4);}
      return .2126*channel(color.r)+.7152*channel(color.g)+.0722*channel(color.b);
    }
    function contrastRatio(a,b){
      var left=colorLuminance(a),right=colorLuminance(b);
      return (Math.max(left,right)+.05)/(Math.min(left,right)+.05);
    }
    function isPhotoLayer(value){
      return /url\\((['"]?)(?:data:image\\/(?:jpe?g|png|webp|gif)|https?:)/i.test(String(value||''));
    }
    function isComplexBackgroundValue(value){
      return /(?:gradient|url\\()/i.test(String(value||''));
    }
    function hasPhotoBackground(element){
      var current=element;
      while(current&&current.nodeType===Node.ELEMENT_NODE){
        var style=getComputedStyle(current);
        if(isPhotoLayer(style.backgroundImage))return true;
        var before=getComputedStyle(current,'::before');
        var after=getComputedStyle(current,'::after');
        if(before.content&&before.content!=='none'&&before.display!=='none'&&isPhotoLayer(before.backgroundImage))return true;
        if(after.content&&after.content!=='none'&&after.display!=='none'&&isPhotoLayer(after.backgroundImage))return true;
        current=current.parentElement;
      }
      return false;
    }
    function hasComplexBackground(element){
      var current=element;
      while(current&&current.nodeType===Node.ELEMENT_NODE){
        var style=getComputedStyle(current);
        if(isComplexBackgroundValue(style.backgroundImage))return true;
        var before=getComputedStyle(current,'::before');
        var after=getComputedStyle(current,'::after');
        if(before.content&&before.content!=='none'&&before.display!=='none'&&isComplexBackgroundValue(before.backgroundImage))return true;
        if(after.content&&after.content!=='none'&&after.display!=='none'&&isComplexBackgroundValue(after.backgroundImage))return true;
        current=current.parentElement;
      }
      return false;
    }
    function effectiveBackground(element){
      var layers=[],current=element;
      while(current&&current.nodeType===Node.ELEMENT_NODE){
        var color=parseColor(getComputedStyle(current).backgroundColor);
        if(color&&color.a>.01)layers.push(color);
        if(color&&color.a>=.99)break;
        current=current.parentElement;
      }
      var background={r:255,g:255,b:255,a:1};
      for(var i=layers.length-1;i>=0;i--)background=compositeColor(layers[i],background);
      return background;
    }
    function repairContrast(){
      var body=document.body;if(!body)return;
      var all=body.querySelectorAll('*');
      for(var i=0;i<all.length;i++){
        var el=all[i];
        if(el.hasAttribute('data-recipe-studio-contrast'))continue;
        if(el.closest('svg,canvas,img,video,iframe,script,style,option'))continue;
        var text='';
        for(var j=0;j<el.childNodes.length;j++){var node=el.childNodes[j];if(node.nodeType===Node.TEXT_NODE)text+=node.nodeValue||'';}
        if(!/\\S/.test(text))continue;
        var style=getComputedStyle(el);
        var rect=el.getBoundingClientRect();
        if(rect.width<1||rect.height<1||style.display==='none'||style.visibility==='hidden'||Number(style.opacity)<.2)continue;
        if(style.mixBlendMode&&style.mixBlendMode!=='normal')continue;
        if(hasPhotoBackground(el)||hasComplexBackground(el)){
          el.setAttribute('data-recipe-studio-contrast','unverified');
          if(runtimeUnverified.length<24)healthUnverified('contrast.unverified',{selector:selectorFor(el),evidence:text.trim().slice(0,42),reason:hasPhotoBackground(el)?'photo-background':'gradient-background'});
          continue;
        }
        var foreground=parseColor(style.color);
        if(!foreground||foreground.a<.2)continue;
        var chroma=Math.max(foreground.r,foreground.g,foreground.b)-Math.min(foreground.r,foreground.g,foreground.b);
        var background=effectiveBackground(el);
        var visibleColor=compositeColor(foreground,background);
        var measured=contrastRatio(visibleColor,background);
        if(measured>=3.2)continue;
        if(chroma>70){
          el.setAttribute('data-recipe-studio-contrast','colored');
          if(runtimeUnverified.length<24)healthUnverified('contrast.unverified',{selector:selectorFor(el),evidence:text.trim().slice(0,42),reason:'colored-text'});
          continue;
        }
        var dark={r:44,g:48,b:45,a:1};
        var light={r:242,g:238,b:231,a:1};
        var replacement=contrastRatio(light,background)>=contrastRatio(dark,background)?light:dark;
        var replacementRatio=contrastRatio(replacement,background);
        var evidence=text.trim().slice(0,42)+' · '+measured.toFixed(2)+'→'+replacementRatio.toFixed(2);
        if(replacementRatio>=3.2){
          el.style.setProperty('color',replacement===light?'#f2eee7':'#2c302d','important');
          el.setAttribute('data-recipe-studio-contrast','1');
          healthIssue('contrast.low',{resolved:true,autoFix:'runtime-color',selector:selectorFor(el),evidence:evidence});
        }else{
          el.setAttribute('data-recipe-studio-contrast','manual');
          healthIssue('contrast.low',{resolved:false,autoFix:'none',selector:selectorFor(el),evidence:evidence});
        }
      }
    }
    function scheduleContrast(){
      window.requestAnimationFrame(function(){window.setTimeout(repairContrast,20);});
    }
    function meaningfulText(){
      var body=document.body;if(!body)return 0;
      var count=0;var walker=document.createTreeWalker(body,NodeFilter.SHOW_TEXT);
      var node;
      while((node=walker.nextNode())){
        var text=(node.nodeValue||'').replace(/\\s+/g,'');if(text.length<2)continue;
        var el=node.parentElement;if(!el)continue;
        var style=getComputedStyle(el);if(style.display==='none'||style.visibility==='hidden'||Number(style.opacity)===0)continue;
        var rect=el.getBoundingClientRect();if(rect.width<1||rect.height<1)continue;
        count+=text.length;if(count>=8)break;
      }
      return count;
    }
    function buildFallback(){
      if(document.querySelector('[data-recipe-studio-fallback]'))return;
      var body=document.body;if(!body)return;
      var media=body.querySelector('img,svg,canvas,video,iframe,table');
      if(media&&(media.getBoundingClientRect().width>8))return;
      if(meaningfulText()>=8)return;
      var palette={accent:getComputedStyle(document.documentElement).getPropertyValue('--accent')||'#557477'};
      var fields=(config.fields||[]).slice(0,6);
      var root=document.createElement('div');root.setAttribute('data-recipe-studio-fallback','');
      root.innerHTML='<div class="rsf-eyebrow">RECIPE STRUCTURE · 示意</div><h1></h1><p></p><div class="rsf-grid"><section class="rsf-visual"><i></i><i></i><b></b></section><section class="rsf-copy"><span></span><span></span><span></span><span></span></section></div><div class="rsf-fields"></div><footer>按配方字段规则生成 · 不是原模板渲染</footer>';
      root.querySelector('h1').textContent=config.name;
      root.querySelector('p').textContent=config.description||'按配方字段与用途生成的轻量结构示意。';
      var fieldBox=root.querySelector('.rsf-fields');
      if(fields.length){for(var i=0;i<fields.length;i++){var chip=document.createElement('span');chip.textContent=fields[i];fieldBox.appendChild(chip);}}
      else{fieldBox.textContent=config.category;}
      var style=document.createElement('style');
      style.textContent='[data-recipe-studio-fallback]{box-sizing:border-box;width:100%;min-height:100%;padding:clamp(18px,5vw,38px);background:#fffdfa;color:#2c302d;font-family:"Segoe UI","Microsoft YaHei",sans-serif}[data-recipe-studio-fallback] *{box-sizing:border-box}[data-recipe-studio-fallback] .rsf-eyebrow{color:'+palette.accent+';font:10px/1.4 "Courier New",monospace;letter-spacing:.16em}[data-recipe-studio-fallback] h1{margin:10px 0 7px;font:600 clamp(20px,4vw,30px)/1.2 Georgia,"Songti SC",serif}[data-recipe-studio-fallback] p{max-width:48em;margin:0 0 14px;color:#66706a;font-size:12px;line-height:1.65}[data-recipe-studio-fallback] .rsf-grid{display:grid;grid-template-columns:minmax(0,1.05fr) minmax(0,.95fr);gap:10px}[data-recipe-studio-fallback] .rsf-visual{position:relative;min-height:150px;overflow:hidden;border:1px solid #e3ded3;border-radius:11px;background:linear-gradient(145deg,#edf2ee,#fbfaf6)}[data-recipe-studio-fallback] .rsf-visual i{position:absolute;bottom:30px;width:44%;height:55%;background:#c9d6ce;clip-path:polygon(50% 0,100% 100%,0 100%)}[data-recipe-studio-fallback] .rsf-visual i:nth-child(1){left:8%}[data-recipe-studio-fallback] .rsf-visual i:nth-child(2){left:40%;bottom:24px;width:52%;height:64%;opacity:.82}[data-recipe-studio-fallback] .rsf-visual b{position:absolute;top:20px;right:20px;width:26px;height:26px;border-radius:50%;background:#d9a441;opacity:.7}[data-recipe-studio-fallback] .rsf-copy{display:flex;flex-direction:column;justify-content:center;gap:10px;padding:18px;border:1px solid #e3ded3;border-radius:11px}[data-recipe-studio-fallback] .rsf-copy span{display:block;width:86%;height:7px;border-radius:99px;background:#e2e4de}[data-recipe-studio-fallback] .rsf-copy span:first-child{height:11px;background:#cfd4cd}[data-recipe-studio-fallback] .rsf-fields{display:flex;flex-wrap:wrap;gap:5px;margin-top:12px}[data-recipe-studio-fallback] .rsf-fields span{padding:2px 7px;border-radius:5px;color:#557477;background:#edf2ee;font:9px/1.5 "Cascadia Mono",Consolas,monospace}[data-recipe-studio-fallback] footer{margin-top:12px;padding-top:9px;border-top:1px solid #e3ded3;color:#747b73;font-size:9.5px}@media(max-width:520px){[data-recipe-studio-fallback] .rsf-grid{grid-template-columns:1fr}[data-recipe-studio-fallback] .rsf-visual{min-height:120px}}';
      root.prepend(style);body.innerHTML='';body.appendChild(root);
      healthIssue('render.preview-fallback',{resolved:false,autoFix:'schematic',evidence:'模板没有可见内容，已生成结构示意'});
    }
    function fit(){
      if(!config.compact)return;
      var root=document.documentElement;
      root.setAttribute('data-rs-thumb-fixed','1');
      if(document.body){
        var bg=getComputedStyle(document.body).backgroundColor;
        if(bg&&bg!=='rgba(0, 0, 0, 0)')root.style.backgroundColor=bg;
      }
    }
    function detectLayout(){
      var body=document.body;if(!body)return;
      var root=document.documentElement;
      if(!config.compact&&!root.hasAttribute('data-rs-layout-overflow')&&root.scrollWidth>innerWidth+2){
        root.setAttribute('data-rs-layout-overflow','1');
        healthIssue('layout.horizontal-overflow',{resolved:false,autoFix:'fit',evidence:'页面宽度 '+root.scrollWidth+'px，视口 '+innerWidth+'px'});
      }
      var all=body.querySelectorAll('*');
      var clipped=0,tiny=0;
      for(var i=0;i<all.length;i++){
        var el=all[i];
        if(el.closest('svg,canvas,img,video,iframe,script,style,option'))continue;
        var text='';
        for(var j=0;j<el.childNodes.length;j++){var node=el.childNodes[j];if(node.nodeType===Node.TEXT_NODE)text+=node.nodeValue||'';}
        text=text.replace(/\\s+/g,' ').trim();
        if(text.length<3)continue;
        var style=getComputedStyle(el);
        var rect=el.getBoundingClientRect();
        if(rect.width<1||rect.height<1||style.display==='none'||style.visibility==='hidden'||Number(style.opacity)<.2)continue;
        var size=parseFloat(style.fontSize||'0');
        if(size>0&&size<7.5){
          tiny++;
        }
        if(clipped<5&&!el.hasAttribute('data-recipe-studio-layout')&&(style.overflow==='hidden'||style.overflow==='clip')&&style.textOverflow!=='ellipsis'){
          if(el.scrollHeight>el.clientHeight+4&&el.clientHeight>0&&el.scrollWidth<=el.clientWidth+2){
            el.setAttribute('data-recipe-studio-layout','clipped');
            clipped++;
            healthIssue('layout.clipped-text',{resolved:false,autoFix:'none',selector:selectorFor(el),evidence:text.slice(0,56)});
          }
        }
      }
      if(tiny>0&&!root.hasAttribute('data-rs-tiny-text')){
        root.setAttribute('data-rs-tiny-text','1');
        healthIssue('readability.tiny-text',{resolved:false,autoFix:'none',severity:'info',count:tiny,evidence:tiny+' 个文本节点小于 7.5px'});
      }
    }
    function ready(){
      fillInputs();fixImages();scheduleContrast();
      window.setTimeout(fit,30);
      window.setTimeout(function(){fit();repairContrast();buildFallback();detectLayout();publishHealth();},900);
      window.setTimeout(function(){repairContrast();fit();detectLayout();publishHealth();},1800);
    }
    if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',ready);
    else ready();
    window.addEventListener('load',function(){window.setTimeout(function(){fit();repairContrast();buildFallback();detectLayout();publishHealth();},120);});
    if(document.fonts&&document.fonts.ready)document.fonts.ready.then(function(){window.setTimeout(function(){fit();repairContrast();detectLayout();publishHealth();},30);}).catch(function(){});
    if(window.MutationObserver&&document.body){
      var pending=0;
      new MutationObserver(function(records){
        for(var i=0;i<records.length;i++){
          var target=records[i].target;
          if(records[i].type==='attributes'&&target&&target.tagName==='IMG')rewriteImageSrc(target);
        }
        if(pending)window.clearTimeout(pending);
        pending=window.setTimeout(function(){fixImages();repairContrast();fit();detectLayout();publishHealth();},120);
      }).observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['src']});
    }
  })();<\/script>`;
}

function addPreviewShell(html, item, options = {}) {
  const injection = previewRuntime(item, options);
  let out = String(html || "");
  const head = out.match(/<head\b[^>]*>/i);
  if (head) {
    const at = head.index + head[0].length;
    out = `${out.slice(0, at)}${injection}${out.slice(at)}`;
  } else if (/<html\b/i.test(out)) {
    out = out.replace(/<html\b([^>]*)>/i, `<html$1><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${injection}</head>`);
  } else {
    out = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${injection}</head><body>${out}</body></html>`;
  }
  return out;
}

function referenceDocument(item, bodyText) {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
  html,body{scrollbar-width:none;-ms-overflow-style:none}
  html::-webkit-scrollbar,body::-webkit-scrollbar,*::-webkit-scrollbar{width:0!important;height:0!important;display:none!important}
  body{margin:0;background:#F6F2E9;color:#2B2822;font:14px/1.75 "Segoe UI","Microsoft YaHei",sans-serif}
  main{max-width:720px;margin:0 auto;padding:44px 26px 34px}
  .eyebrow{font:11px/1.4 "Courier New",monospace;letter-spacing:.18em;color:#7B766B;text-transform:uppercase}
  h1{margin:8px 0 12px;font:500 28px/1.25 Georgia,"Songti SC",serif}
  .lead{margin:0 0 24px;color:#5E5A52;font-size:15px}
  pre{white-space:pre-wrap;word-break:break-word;background:#FFFDF9;border:1px solid #E5DFD3;border-radius:12px;padding:18px 20px;font:12.5px/1.75 "Cascadia Mono",Consolas,monospace}
  .badge{display:inline-flex;padding:2px 8px;border-radius:99px;background:#E6EEE8;color:#2F5D50;font-size:11px}
  </style></head><body><main><p class="eyebrow">RECIPE · REFERENCE</p><h1>${escapeHtml(item.name)}</h1><p class="lead">${escapeHtml(item.description || "参考配方")}</p><span class="badge">${escapeHtml(item.packageName || item.packageId)}</span><pre>${escapeHtml(bodyText)}</pre></main></body></html>`;
}

export function buildPreview(item, recipesDir, options = {}) {
  const repair = options.repair !== false;
  const compact = options.compact === true;
  const issues = [];
  const ctx = { repair, issues, bytes: 0, compact };

  if (!item.templatePath) {
    let body = "";
    try {
      body = fs.readFileSync(path.join(recipesDir, item.packageId, "SKILL.md"), "utf8");
    } catch {
      body = item.description || "这个配方没有可预览的卡片模板。";
    }
    body = body.replace(/^---[\s\S]*?---\s*/, "");
    const html = referenceDocument(item, body.slice(0, 16000));
    const health = classifyPreview({
      referenceOnly: true,
      previewHtml: html,
      previewIssues: issues,
      htmlBytes: Buffer.byteLength(html),
    });
    return {
      html: embedPreviewHealth(html, health),
      issues,
      repaired: false,
      bytes: Buffer.byteLength(body),
      health,
    };
  }

  const templateFile = path.join(recipesDir, item.packageId, item.templatePath);
  let html = "";
  let templateSource = "";
  try {
    html = fs.readFileSync(templateFile, "utf8");
    templateSource = html;
  } catch {
    const health = classifyPreview({
      templatePath: item.templatePath,
      previewIssues: [{ kind: "missing-template", message: "模板文件无法读取" }],
    });
    return {
      html: embedPreviewHealth(`<div style="padding:40px;font:14px sans-serif;color:#8b2c1f">模板文件无法读取:${escapeHtml(item.templatePath)}</div>`, health),
      issues: [{ kind: "missing-template", message: "模板文件无法读取" }],
      repaired: false,
      bytes: 0,
      health,
    };
  }

  html = rewriteTagResources(html, path.dirname(templateFile), ctx);
  html = fillPlaceholders(html, item);
  html = fillCardState(html, item);
  const assets = collectAssetUris(templateSource, path.dirname(templateFile), { ...ctx, bytes: 0 }, html);
  if (looksLikeEmptyBlueprint(html, templateSource)) {
    const schematic = buildSchematic(item, templateSource, path.dirname(templateFile), { compact, repair });
    const previewHtml = addPreviewShell(schematic.html, item, { compact, repair, assets });
    const health = classifyPreview({
      source: templateSource,
      previewHtml: schematic.html,
      previewIssues: issues,
      repaired: true,
      schematic: true,
      templatePath: item.templatePath,
      htmlBytes: schematic.bytes,
    });
    return {
      html: embedPreviewHealth(previewHtml, health),
      issues,
      repaired: true,
      schematic: true,
      bytes: schematic.bytes,
      health,
    };
  }
  html = addPreviewShell(html, item, { compact, repair, assets });
  const health = classifyPreview({
    source: templateSource,
    previewHtml: html,
    previewIssues: issues,
    repaired: repair && issues.length > 0,
    templatePath: item.templatePath,
    htmlBytes: Buffer.byteLength(html),
  });
  return {
    html: embedPreviewHealth(html, health),
    issues,
    repaired: repair && issues.length > 0,
    bytes: ctx.bytes,
    health,
  };
}
