import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { firstParagraph, parseFrontmatter } from "./frontmatter.js";

export const CATEGORIES = [
  "交互卡片",
  "数据与报告",
  "流程与指引",
  "架构与流程",
  "对比与决策",
  "资料与凭证",
  "版式与构图",
  "配色与风格",
  "图像与插画",
  "其他",
];

export const CATEGORY_GUIDE = {
  "交互卡片": "用户要点击、输入、勾选、调节、计时、答题或完成小游戏;核心价值是交互与状态,不是静态展示。便签、待办、表单、提问卡、钢琴、流程控制面板都归这里。",
  "数据与报告": "主要呈现数字、指标、图表、表格、看板、日报或巡检摘要;信息以数据关系为核心。",
  "流程与指引": "解释一件事按什么顺序做:教程、工作流、路线图、清单、日程、机场指引、自动化步骤。",
  "架构与流程": "解释一个系统由哪些部分组成、彼此怎么连接、数据或请求怎么流动:系统架构图、模块边界图、依赖图、数据流图、调用链、时序图、ER 图、部署拓扑、状态机、接口与数据模型设计。重点是结构与关系,不是视觉排版。",
  "对比与决策": "并排比较多个方案、价格、优缺点或做决策;常见 A/B、VS、分档台账、天平、选择清单。",
  "资料与凭证": "结构化静态资料:个人资料、名片、来信、小票、发票、证书、档案、讲义、参考卡、速查手册。",
  "版式与构图": "提供页面或卡片的整体构图模板:海报、杂志、报纸、编辑排版、导视、信息板、公告板、布局变体;重点是版式与信息层级。",
  "配色与风格": "定义主题皮肤、配色、字体气质、材质和装饰语言:暗色科技、极简黑白、渐变、霓虹、玻璃拟态、复古电影、剧场氛围。",
  "图像与插画": "主要定义插画、角色、漫画、像素画、卡牌、玩具或生图画风;重点是图像语言而不是页面排版。",
  "其他": "无法明确归入以上用途时使用;不要因为拿不准就随便丢进来。",
};

export const LEGACY_CATEGORY_MAP = {
  "交互与工具": "交互卡片",
  "流程与步骤": "流程与指引",
  "数据与汇报": "数据与报告",
  "对比与选型": "对比与决策",
  "信息与资料": "资料与凭证",
  "参考与文档": "资料与凭证",
  "版式与风格": "版式与构图",
  "视觉与插画": "图像与插画",
  "视觉": "图像与插画",
  "数据": "数据与报告",
};

const CATEGORY_PRIORITY = [
  "交互卡片",
  "对比与决策",
  "数据与报告",
  "流程与指引",
  "架构与流程",
  "图像与插画",
  "配色与风格",
  "版式与构图",
  "资料与凭证",
];

const RULES = [
  {
    category: "交互卡片",
    strong: [
      "ask-user", "question card", "提问卡片", "问卷", "表单", "form",
      "calculator", "计算器", "todo", "待办", "pomodoro", "番茄钟",
      "timer", "计时器", "counter", "计数器", "toggle", "开关", "picker",
      "选择器", "quiz", "测验", "答题", "interactive", "交互", "playable",
      "小游戏", "控制面板", "controller", "checkin", "打卡", "便签", "note",
      "钢琴", "piano", "弹奏", "老虎机", "拉杆", "转轮", "工作树", "分支", "命令面板", "卡片控件",
    ],
    weak: ["button", "按钮", "click", "点击", "slider", "拖动", "state", "状态", "记录", "核对"],
  },
  {
    category: "对比与决策",
    strong: [
      "comparison", "compare", "versus", " vs ", "duel", "对决",
      "对比", "选型", "方案对比", "pricing", "报价", "价格表",
      "pros and cons", "优缺点", "decision", "决策", "ledger", "台账",
      "tiered", "分档", "shortlist", "候选清单", "天平", "权衡",
    ],
    weak: ["option", "选项", "a/b", "取舍"],
  },
  {
    category: "数据与报告",
    strong: [
      "dashboard", "数据看板", "看板", "kanban", "metric", "kpi",
      "chart", "图表", "report", "汇报", "analytics", "分析",
      "digest", "摘要", "finance", "财务", "budget", "预算",
      "data table", "数据表", "表格", "摘要卡片", "自动化摘要", "日报",
      "巡检", "巡检建议", "阅读与数据", "数据可视化", "数据色盘",
    ],
    weak: ["data", "数据", "number", "数字", "stat", "统计", "指标", "阅读"],
  },
  {
    category: "流程与指引",
    strong: [
      "workflow", "工作流", "step-by-step", "步骤", "流程", "timeline",
      "时间线", "roadmap", "路线图", "onboarding", "新手指引", "how-to",
      "教程", "checklist", "检查清单", "plan", "计划", "calendar",
      "日程", "automation", "自动化", "pipeline", "流水线", "机场", "通道",
      "指引", "便签纸流程",
    ],
    weak: ["next", "下一步", "stage", "阶段", "progress", "进度", "清单"],
  },
  {
    category: "架构与流程",
    strong: [
      "architecture", "system design", "system architecture", "module map",
      "data flow", "sequence diagram", "er diagram", "deployment diagram",
      "topology", "c4 model", "api design", "schema design", "state machine",
      "架构图", "系统架构", "技术架构", "部署架构", "服务架构", "分层架构",
      "模块图", "模块边界", "依赖图", "数据流", "调用链", "时序图",
      "部署拓扑", "拓扑图", "er 图", "数据库设计", "表结构", "数据模型",
      "接口设计", "状态机", "服务拆分", "微服务", "消息队列", "网关",
    ],
    weak: ["模块", "依赖", "接口", "服务", "数据库", "缓存", "队列", "链路", "schema", "api"],
  },
  {
    category: "资料与凭证",
    strong: [
      "profile", "个人资料", "名片", "postcard", "明信片", "letter",
      "来信", "receipt", "小票", "invoice", "发票", "certificate",
      "证书", "dossier", "档案", "glossary", "术语表", "contact",
      "联系方式", "cheatsheet", "速查", "manual", "手册",
      "documentation", "文档", "reference", "参考资料", "notice", "讲义",
      "参考卡", "凭证", "档案卡", "来信卡",
    ],
    weak: ["info", "信息", "detail", "详情", "record", "记录", "公告", "阅读"],
  },
  {
    category: "图像与插画",
    strong: [
      "illustration", "插画", "comic", "漫画", "pixel art", "像素画",
      "character design", "角色设计", "mascot", "吉祥物", "tcg", "卡牌",
      "toy", "玩具", "animal", "动物", "holo", "全息", "image generation",
      "image-gen", "生图", "art style", "画风", "visual style", "视觉风格",
      "卡通", "角色", "像素",
    ],
    weak: ["photo", "照片", "art", "艺术", "texture", "纹理", "图片"],
  },
  {
    category: "配色与风格",
    strong: [
      "配色", "色盘", "palette", "color scheme", "渐变", "gradient",
      "霓虹", "neon", "暗黑", "dark theme", "黑底", "玻璃拟态",
      "glassmorphism", "材质", "texture", "阴影", "复古", "vintage",
      "极简黑白", "灰阶", "单色", "色彩", "主题皮肤", "主题",
      "故障", "录屏", "幕布", "舞台", "胶片", "电影", "黑色电影", "嘉年华",
      "光效", "扫描线", "透视网格", "色调",
    ],
    weak: ["style", "minimal", "极简", "dark", "暗色", "金色", "暖色", "冷色", "金属"],
  },
  {
    category: "版式与构图",
    strong: [
      "layout", "版式", "布局", "构图", "template", "模板",
      "magazine", "杂志", "editorial", "编辑排版", "newspaper", "报纸",
      "poster", "海报", "swiss", "瑞士", "signage", "导视", "metro",
      "站牌", "信息板", "公告板", "公告栏", "木质公告板", "剪报", "排版",
      "grid", "typography", "字体", "留白", "版心", "头条",
      "图片布局", "图片排布", "brutalist", "粗野", "hud",
    ],
    weak: ["style", "风格", "网格"],
  },
];

const VISUAL_TAG_RE = /<img\b|<svg\b|<canvas\b|<video\b|<iframe\b|<input\b|<textarea\b|<select\b/i;

export function createId(packageId, templatePath = "") {
  return templatePath ? `${packageId}::${templatePath}` : packageId;
}

export function isValidId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 512 && !value.includes("\0");
}

export function splitId(id) {
  if (!isValidId(id)) return null;
  const at = id.indexOf("::");
  if (at === -1) return { packageId: id, templatePath: "" };
  return {
    packageId: id.slice(0, at),
    templatePath: id.slice(at + 2),
  };
}

export function classify(text) {
  const haystack = String(text ?? "").toLowerCase();
  const scored = [];
  for (const rule of RULES) {
    let score = 0;
    for (const word of rule.strong) {
      if (haystack.includes(String(word).toLowerCase())) score += 4;
    }
    for (const word of rule.weak) {
      if (haystack.includes(String(word).toLowerCase())) score += 1;
    }
    if (score > 0) scored.push({ category: rule.category, score });
  }
  if (!scored.length) return "其他";
  scored.sort((a, b) => b.score - a.score || CATEGORY_PRIORITY.indexOf(a.category) - CATEGORY_PRIORITY.indexOf(b.category));
  return scored[0].category;
}

function decodeEntities(text) {
  return String(text ?? "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

export function visibleText(html) {
  return decodeEntities(
    String(html ?? "")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  ).replace(/\s+/g, " ").trim();
}

function parseJsonScript(html, attr) {
  const pattern = new RegExp(`<script[^>]*${attr}[^>]*>([\\s\\S]*?)<\\/script>`, "i");
  const match = String(html ?? "").match(pattern);
  if (!match) return null;
  try {
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

export function extractTemplateMeta(html) {
  const source = String(html ?? "");
  const titleMatch = source.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeEntities(titleMatch[1]).replace(/\s+/g, " ").trim() : "";
  const manifest = parseJsonScript(source, "data-card-manifest");
  const state = parseJsonScript(source, "data-card-state");
  const schema = manifest && manifest.stateSchema && typeof manifest.stateSchema === "object"
    ? manifest.stateSchema
    : null;
  const properties = schema && schema.properties && typeof schema.properties === "object"
    ? Object.keys(schema.properties)
    : [];
  const required = schema && Array.isArray(schema.required) ? schema.required.filter(Boolean) : [];
  const placeholders = Array.from(new Set(Array.from(source.matchAll(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g)).map((m) => m[1]))).slice(0, 24);
  const body = visibleText(source);
  return {
    manifest,
    state,
    title,
    schema,
    properties,
    required,
    placeholders,
    hasScript: /<script\b/i.test(source),
    hasStyle: /<style\b|rel=["']?stylesheet/i.test(source),
    hasVisual: VISUAL_TAG_RE.test(source),
    textLength: body.length,
    preferredWidthPx: Number(manifest?.display?.preferredWidthPx) || null,
  };
}

function localRefs(html) {
  const out = [];
  const source = String(html ?? "");
  const attrRe = /\b(src|href|poster|data)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  let match;
  while ((match = attrRe.exec(source))) {
    const value = match[3] ?? match[4] ?? match[5] ?? "";
    if (value && /\.(?:css|js|mjs|png|jpe?g|webp|gif|svg|woff2?|ttf|otf|json|html?)(?:[?#].*)?$/i.test(value.trim())) {
      out.push(value.trim());
    }
  }
  const cssUrlRe = /url\(\s*(["']?)([^"')]+)\1\s*\)/gi;
  while ((match = cssUrlRe.exec(source))) {
    if (match[2] && /\.(?:css|js|mjs|png|jpe?g|webp|gif|svg|woff2?|ttf|otf)(?:[?#].*)?$/i.test(match[2].trim())) {
      out.push(match[2].trim());
    }
  }
  return Array.from(new Set(
    out.filter((value) => value && !value.startsWith("#") && !/^(?:data|blob|https?|mailto|tel|javascript):/i.test(value)),
  ));
}

function resolveRef(templateDir, value) {
  const clean = String(value || "").split(/[?#]/, 1)[0];
  if (!clean || clean.startsWith("/") || /^[A-Za-z]:[\\/]/.test(clean) || clean.startsWith("\\")) return null;
  const candidates = [
    path.resolve(templateDir, clean),
    path.resolve(templateDir, "..", clean),
  ];
  return candidates.find((file) => fs.existsSync(file)) || candidates[0];
}

export function inspectTemplate(item, templateFile, prepared = null) {
  let html = typeof prepared?.html === "string" ? prepared.html : "";
  if (!html) {
    try {
      html = fs.readFileSync(templateFile, "utf8");
    } catch {
      return {
        status: "broken",
        issues: [{ kind: "missing-template", message: "模板文件无法读取" }],
      };
    }
  }

  const meta = prepared?.meta || extractTemplateMeta(html);
  const dir = path.dirname(templateFile);
  const missingAssets = [];
  for (const ref of localRefs(html)) {
    const file = resolveRef(dir, ref);
    if (file && !fs.existsSync(file)) missingAssets.push(ref);
  }
  const issues = [];
  if (missingAssets.length) {
    issues.push({
      kind: "missing-assets",
      message: `${missingAssets.length} 个相对素材未随包提供`,
      values: missingAssets.slice(0, 6),
    });
  }
  if (meta.textLength < 30 && !meta.hasVisual && !meta.hasScript) {
    issues.push({ kind: "empty-preview", message: "模板没有可见内容,预览可能为空白" });
  }
  if (meta.placeholders.length && !meta.state) {
    issues.push({
      kind: "unfilled-placeholders",
      message: `含 ${meta.placeholders.length} 个未填充占位符`,
      values: meta.placeholders.slice(0, 6),
    });
  }
  return {
    status: issues.length ? "repair" : "ok",
    issues,
    meta,
    missingAssets,
  };
}

function parseTemplateBullets(body) {
  const map = new Map();
  for (const line of String(body ?? "").split(/\r?\n/)) {
    const match = line.match(/^\s*-\s*`?(assets\/[^`\s]+\.html)`?\s*[—–-]\s*(.+)$/);
    if (!match) continue;
    const key = match[1].replace(/\\/g, "/");
    const rest = match[2].trim();
    const nameMatch = rest.match(/^(.+?)(?:[((]|。|,|;|$)/);
    const name = (nameMatch ? nameMatch[1] : rest).replace(/\*\*/g, "").trim();
    map.set(key, { name, description: rest.replace(/\*\*/g, "").trim() });
  }
  return map;
}

function titleFromPath(templatePath) {
  return path.basename(templatePath)
    .replace(/\.card\.html$/i, "")
    .replace(/\.html?$/i, "")
    .replace(/-blank$/i, "")
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
    .trim();
}

function tagsFor(packageId, templatePath, description) {
  const words = `${packageId} ${templatePath} ${description}`
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/g)
    .filter((word) => word.length >= 2 && word.length <= 18);
  return Array.from(new Set(words)).slice(0, 6);
}

function hashText(text, length = 8) {
  return crypto.createHash("sha1").update(String(text || "")).digest("hex").slice(0, length);
}

function readSkill(packageDir) {
  const file = path.join(packageDir, "SKILL.md");
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const parsed = parseFrontmatter(text);
  const name = String(parsed.data.name || path.basename(packageDir)).trim();
  const description = String(parsed.data.description || firstParagraph(parsed.body)).trim();
  return {
    name,
    description,
    profile: String(parsed.data.profile || "").trim(),
    defaultEnabled: String(parsed.data["default-enabled"] || "").toLowerCase() !== "false",
    recipeType: normalizeRecipeType(parsed.data["recipe-type"] || parsed.data.recipeType),
    keywords: parseKeywords(parsed.data.keywords || parsed.data.triggers || parsed.data.tags),
    body: parsed.body,
    templateMap: parseTemplateBullets(parsed.body),
  };
}

export const RECIPE_TYPES = ["visual", "structure"];

export function normalizeRecipeType(value) {
  const text = String(value || "").trim().toLowerCase();
  if (!text) return "";
  if (/(structure|architecture|diagram|system|架构|结构)/.test(text)) return "structure";
  return "visual";
}

function parseKeywords(value) {
  return String(value || "")
    .replace(/^[\[(（]|[)\]}）]$/g, "")
    .split(/[,，、;；/|\s]+/)
    .map((word) => word.replace(/^["'“”]|["'“”]$/g, "").trim())
    .filter((word) => word.length >= 2 && word.length <= 24)
    .slice(0, 12);
}

function walkHtml(root, base = root, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      walkHtml(full, base, out);
      continue;
    }
    if (!entry.isFile() || !/\.(?:card\.)?html?$/i.test(entry.name)) continue;
    const rel = path.relative(base, full).split(path.sep).join("/");
    if (/\.card\.html$/i.test(entry.name) || /^assets\/examples\/.+\/index\.html$/i.test(rel)) {
      out.push(rel);
    }
  }
  return out;
}

function parsePackage(packageId, recipesDir) {
  const packageDir = path.join(recipesDir, packageId);
  const skill = readSkill(packageDir);
  if (!skill) return null;
  const templates = walkHtml(packageDir);
  const items = [];
  for (const templatePath of templates) {
    const file = path.join(packageDir, templatePath);
    let html = "";
    try {
      html = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const meta = extractTemplateMeta(html);
    const bullet = skill.templateMap.get(templatePath);
    const fallbackName = titleFromPath(templatePath);
    const example = /^assets\/examples\//i.test(templatePath);
    const exampleTitle = String(meta.title || fallbackName).replace(/^Hana Card Style\s*·\s*/i, "");
    const originalName = bullet?.name || (example ? `${skill.name} · ${exampleTitle}` : (meta.title || fallbackName));
    const description = bullet?.description || skill.description || "";
    const textForCategory = `${packageId} ${templatePath} ${originalName} ${description} ${meta.properties.join(" ")}`;
    const category = classify(textForCategory);
    const recipeType = skill.recipeType || (category === "架构与流程" ? "structure" : "visual");
    const issueInfo = inspectTemplate({ packageId, templatePath }, file, { html, meta });
    items.push({
      id: createId(packageId, templatePath),
      packageId,
      packageName: skill.name,
      templatePath,
      kind: example ? "example" : "template",
      originalName,
      name: originalName,
      description,
      category,
      recipeType,
      keywords: skill.keywords,
      tags: tagsFor(packageId, templatePath, `${description} ${(meta.properties || []).join(" ")}`),
      requiredFields: meta.required,
      fields: meta.properties,
      placeholders: meta.placeholders,
      textLength: meta.textLength,
      preferredWidthPx: meta.preferredWidthPx,
      size: Buffer.byteLength(html),
      status: issueInfo.status,
      issues: issueInfo.issues,
      sourceHash: hashText(html),
    });
  }

  if (items.length === 0) {
    items.push({
      id: createId(packageId),
      packageId,
      packageName: skill.name,
      templatePath: "",
      kind: "reference",
      originalName: skill.name,
      name: skill.name,
      description: skill.description || firstParagraph(skill.body),
      category: classify(`${skill.name} ${skill.description || ""}`),
      recipeType: skill.recipeType || (classify(`${skill.name} ${skill.description || ""}`) === "架构与流程" ? "structure" : "visual"),
      keywords: skill.keywords,
      tags: tagsFor(packageId, "", skill.description),
      requiredFields: [],
      fields: [],
      placeholders: [],
      textLength: skill.body.length,
      preferredWidthPx: null,
      size: Buffer.byteLength(skill.body),
      status: "ok",
      issues: [],
      sourceHash: hashText(skill.body),
    });
  }

  return {
    id: packageId,
    name: skill.name,
    description: skill.description,
    profile: skill.profile,
    defaultEnabled: skill.defaultEnabled,
    recipeType: skill.recipeType,
    templateCount: items.length,
    items,
  };
}

export function scanRecipes(recipesDir) {
  let entries = [];
  try {
    entries = fs.readdirSync(recipesDir, { withFileTypes: true });
  } catch {
    return { packages: [], items: [], stats: { packages: 0, items: 0, favorites: 0, issues: 0, categories: CATEGORIES } };
  }

  const packages = [];
  const items = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const parsed = parsePackage(entry.name, recipesDir);
    if (!parsed) continue;
    packages.push({
      id: parsed.id,
      name: parsed.name,
      description: parsed.description,
      profile: parsed.profile,
      defaultEnabled: parsed.defaultEnabled,
      templateCount: parsed.templateCount,
    });
    items.push(...parsed.items);
  }

  packages.sort((a, b) => String(a.name).localeCompare(String(b.name), "zh-CN"));
  items.sort((a, b) => String(a.packageName).localeCompare(String(b.packageName), "zh-CN") || String(a.name).localeCompare(String(b.name), "zh-CN"));
  return {
    packages,
    items,
    stats: {
      packages: packages.length,
      items: items.length,
      favorites: 0,
      issues: items.filter((item) => item.status !== "ok").length,
      categories: CATEGORIES,
    },
  };
}

export function categoryOf(value, fallback = "其他", categories = CATEGORIES) {
  const text = String(value || "").trim();
  const mapped = LEGACY_CATEGORY_MAP[text] || text;
  const allowed = Array.isArray(categories) && categories.length ? categories : CATEGORIES;
  if (allowed.includes(mapped)) return mapped;
  return allowed.includes(fallback) ? fallback : (allowed.includes("其他") ? "其他" : allowed[0]);
}
