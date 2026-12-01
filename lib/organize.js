import crypto from "node:crypto";
import { CATEGORIES, CATEGORY_GUIDE, classify } from "./catalog.js";

function parseJsonBlock(text) {
  const source = String(text || "").trim();
  const attempts = [source];
  const fence = source.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) attempts.push(fence[1].trim());
  const objStart = source.indexOf("{");
  const objEnd = source.lastIndexOf("}");
  if (objStart >= 0 && objEnd > objStart) attempts.push(source.slice(objStart, objEnd + 1));
  const arrStart = source.indexOf("[");
  const arrEnd = source.lastIndexOf("]");
  if (arrStart >= 0 && arrEnd > arrStart) attempts.push(source.slice(arrStart, arrEnd + 1));
  for (const attempt of attempts) {
    try {
      const value = JSON.parse(attempt);
      if (Array.isArray(value)) return value;
      if (value && Array.isArray(value.items)) return value.items;
    } catch {
      // try next shape
    }
  }
  return [];
}

function cleanText(value, max) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .replace(/^["'“”]+|["'“”]+$/g, "")
    .trim()
    .slice(0, max);
}

function normalizeTags(tags, fallback) {
  const list = Array.isArray(tags) ? tags : String(tags || "").split(/[,，;；\s]+/);
  const out = Array.from(new Set(
    list.map((tag) => cleanText(tag, 20)).filter(Boolean),
  )).slice(0, 8);
  return out.length ? out : (Array.isArray(fallback) ? fallback.slice(0, 8) : []);
}

export function localOrganize(item, options = {}) {
  const categories = Array.from(new Set([...CATEGORIES, ...(options.customCategories || [])]));
  const category = categories.includes(item.category)
    ? item.category
    : classify(`${item.originalName} ${item.description} ${item.templatePath}`);
  const description = cleanText(
    item.description
      || `${item.packageName || item.packageId} 的${category}配方,适合作为版式与内容组织的参考。`,
    180,
  );
  return {
    id: item.id,
    name: cleanText(item.name || item.originalName, 80),
    description,
    category,
    tags: normalizeTags(item.tags, [category, item.packageId]),
    translatedAt: "",
  };
}

function promptFor(batch, categories = CATEGORIES) {
  const payload = batch.map((item) => ({
    id: item.id,
    package: item.packageName || item.packageId,
    template: item.templatePath,
    name: item.originalName || item.name,
    description: item.description,
    currentCategory: item.category,
    tags: item.tags,
    requiredFields: item.requiredFields,
    fields: item.fields,
    preview: String(item.previewText || "").slice(0, 900),
  }));
  return [
    "你在整理一个 Hana 配方库。请为每个配方给出适合中文界面的名称、简介、分类和标签。",
    `分类必须从这些值里选一个:${categories.join("、")}`,
    "分类定义:",
    ...categories.filter((category) => CATEGORY_GUIDE[category]).map((category) => `- ${category}:${CATEGORY_GUIDE[category]}`),
    categories.some((category) => !CATEGORIES.includes(category))
      ? `用户自建分类:${categories.filter((category) => !CATEGORIES.includes(category)).join("、")}。描述匹配时优先沿用用户分类。`
      : "",
    "判断顺序:先判断配方的主要用途,再考虑视觉表现。交互 > 对比决策 > 数据报告 > 流程指引 > 架构与流程 > 图像插画 > 配色风格 > 版式构图 > 资料凭证。",
    "只有主要价值是系统组成、模块边界、依赖关系、数据或请求怎么流动时,才选“架构与流程”;教程步骤与操作顺序仍归“流程与指引”。",
    "只在主要价值确实是页面构图和信息层级时选“版式与构图”;只有主要价值是主题皮肤、配色、材质或装饰语言时才选“配色与风格”。",
    "不要因为出现“模板”“风格”“配色”“卡片”就把任何配方都归到版式或配色;先用用途判断。",
    "也不要使用“其他”来偷懒;只有确实无法归入任何一类时才用。",
    "要求:",
    "1) 名称保留原配方辨识度;英文名翻译成自然中文,不超过 18 个汉字;",
    "2) 简介写清它适合做什么,不超过 60 个汉字;英文简介要翻译,不要逐词直译;",
    "3) 标签 2-5 个简体中文词,不要重复分类;",
    "4) 不要编造模板没有的能力。",
    '只输出 JSON:{"items":[{"id":"...","name":"...","description":"...","category":"...","tags":["..."]}]},不要解释。',
    `待整理:${JSON.stringify(payload)}`,
  ].join("\n");
}

function pickDefaultModel(models) {
  const usable = models.filter((model) => model && model.provider && model.id);
  return usable.find((model) => model.isCurrent === true)
    || usable.find((model) => model.provider === "magpie" && /deepseek-v4\.1-flash/i.test(String(model.id)))
    || usable.find((model) => Array.isArray(model.input) ? model.input.includes("text") : true)
    || usable[0]
    || null;
}

async function resolveDefaultModel(sdk) {
  const catalog = await sdk.models.list();
  const models = Array.isArray(catalog?.models) ? catalog.models : Array.isArray(catalog) ? catalog : [];
  const model = pickDefaultModel(models);
  if (!model) throw new Error("没有可用模型");
  return model;
}

async function hostModelText(sdk, model, prompt, systemPrompt) {
  const requestId = crypto.randomUUID();
  let streamed = "";
  let completed = "";
  for await (const event of sdk.models.streamEvents({
    requestId,
    provider: String(model.provider),
    model: String(model.id),
    systemPrompt,
    messages: [{ role: "user", content: prompt }],
    temperature: 0.2,
    maxTokens: 3200,
  })) {
    if (event.type === "text-delta") streamed += event.delta || "";
    else if (event.type === "done") {
      const parts = Array.isArray(event.assistant?.content) ? event.assistant.content : [];
      completed = parts.filter((part) => part?.type === "text").map((part) => part.text || "").join("");
    } else if (event.type === "error") {
      throw new Error(event.message || event.code || "模型返回错误");
    }
  }
  const text = completed || streamed;
  if (!text.trim()) throw new Error("模型没有返回内容");
  return text;
}

async function mapLimit(items, limit, task) {
  const output = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      output[index] = await task(items[index], index);
    }
  });
  await Promise.all(workers);
  return output;
}

export async function aiOrganize(sdk, items, options = {}) {
  const categories = Array.isArray(options.categories) && options.categories.length
    ? Array.from(new Set(options.categories))
    : Array.from(new Set([...CATEGORIES, ...(options.customCategories || [])]));
  const batchSize = Math.max(1, Math.min(Number(options.batchSize) || 6, 10));
  const concurrency = Math.max(1, Math.min(Number(options.concurrency) || 3, 6));
  const errors = [];
  const usedModels = new Set();
  const model = await resolveDefaultModel(sdk);
  usedModels.add(`${model.provider}/${model.id}`);

  const batches = [];
  for (let start = 0; start < items.length; start += batchSize) batches.push(items.slice(start, start + batchSize));

  const organizedBatches = await mapLimit(batches, concurrency, async (batch) => {
    const prompt = promptFor(batch, categories);
    const systemPrompt = "你是严谨的中文设计资料整理助手。只输出合法 JSON,不输出 Markdown 代码块。";
    try {
      const text = await hostModelText(sdk, model, prompt, systemPrompt);
      const parsed = parseJsonBlock(text);
      if (!parsed.length) throw new Error("模型没有返回可解析的整理结果");
      const byId = new Map(parsed.filter((entry) => entry && entry.id).map((entry) => [String(entry.id), entry]));
      return batch.map((item) => {
        const hit = byId.get(item.id);
        if (!hit) return localOrganize(item, { customCategories: categories });
        const category = categories.includes(hit.category) ? hit.category : classify(`${hit.category} ${hit.description}`);
        return {
          id: item.id,
          name: cleanText(hit.name || item.name, 80),
          description: cleanText(hit.description || item.description, 180),
          category,
          tags: normalizeTags(hit.tags, item.tags),
          translatedAt: new Date().toISOString(),
        };
      });
    } catch (error) {
      errors.push(String(error?.message || error));
      return batch.map((item) => localOrganize(item, { customCategories: categories }));
    }
  });

  const results = organizedBatches.flat();
  return { results, errors, models: [...usedModels] };
}
