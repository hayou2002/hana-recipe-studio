const FIELD_WEIGHTS = [
  { key: "name", weight: 6, label: "名称" },
  { key: "keywords", weight: 6, label: "关键词" },
  { key: "tags", weight: 4, label: "标签" },
  { key: "category", weight: 3, label: "分类" },
  { key: "packageName", weight: 3, label: "配方包" },
  { key: "description", weight: 2, label: "简介" },
  { key: "templatePath", weight: 1, label: "模板" },
];

const TYPE_ALIASES = {
  visual: "visual",
  视觉: "visual",
  视觉类: "visual",
  structure: "structure",
  结构: "structure",
  结构类: "structure",
  架构: "structure",
};

export function normalizeKind(value) {
  return TYPE_ALIASES[String(value || "").trim().toLowerCase()] || "";
}

export function tokenizeIntent(intent) {
  const text = String(intent || "").toLowerCase();
  const tokens = new Set();
  for (const chunk of text.split(/[^a-z0-9\u4e00-\u9fff]+/g)) {
    if (!chunk) continue;
    for (const run of chunk.match(/[\u4e00-\u9fff]+|[a-z0-9]+/g) || []) {
      if (/[\u4e00-\u9fff]/.test(run)) {
        if (run.length >= 2) tokens.add(run.slice(0, 8));
        for (let index = 0; index + 1 < run.length; index += 1) tokens.add(run.slice(index, index + 2));
      } else if (run.length >= 2) {
        tokens.add(run);
      }
    }
  }
  return Array.from(tokens).slice(0, 120);
}

function fieldText(item, key) {
  const value = item?.[key];
  return Array.isArray(value) ? value.join(" ") : String(value || "");
}

function scoreItem(item, tokens, intent) {
  const haystacks = new Map(FIELD_WEIGHTS.map((field) => [field.key, fieldText(item, field.key).toLowerCase()]));
  let score = 0;
  const hits = [];
  const matchedTokens = new Set();
  for (const token of tokens) {
    for (const field of FIELD_WEIGHTS) {
      if (!haystacks.get(field.key).includes(token)) continue;
      score += field.weight;
      matchedTokens.add(token);
      hits.push({ field: field.label, token });
    }
  }
  const phrase = String(intent || "").toLowerCase().replace(/\s+/g, " ").trim();
  if (phrase.length >= 2 && FIELD_WEIGHTS.some((field) => haystacks.get(field.key).includes(phrase))) {
    score += 8;
    hits.unshift({ field: "整句", token: phrase });
  }
  if (item?.favorite) score += 1.5;

  const seen = new Set();
  const reasons = [];
  for (const hit of hits) {
    const key = `${hit.field}:${hit.token}`;
    if (seen.has(key)) continue;
    seen.add(key);
    reasons.push(`命中${hit.field}「${hit.token}」`);
    if (reasons.length >= 4) break;
  }
  if (item?.favorite) reasons.push("已收藏");
  return { score, reasons, matchedTokens: Array.from(matchedTokens).slice(0, 8) };
}

export function recommendRecipes(items, intent, options = {}) {
  const limit = Math.max(1, Math.min(Number(options.limit) || 3, 8));
  const kind = normalizeKind(options.kind);
  const category = String(options.category || "").trim();
  const favoritesOnly = options.favoritesOnly === true;
  const tokens = tokenizeIntent(intent);

  let pool = Array.isArray(items) ? items.filter(Boolean) : [];
  const poolSize = pool.length;
  const filtered = { kind: 0, category: 0, favorite: 0 };
  if (kind) {
    const before = pool.length;
    pool = pool.filter((item) => (item.recipeType || "visual") === kind);
    filtered.kind = before - pool.length;
  }
  if (category) {
    const before = pool.length;
    pool = pool.filter((item) => item.category === category);
    filtered.category = before - pool.length;
  }
  if (favoritesOnly) {
    const before = pool.length;
    pool = pool.filter((item) => item.favorite);
    filtered.favorite = before - pool.length;
  }

  const scored = pool
    .map((item) => ({ item, ...scoreItem(item, tokens, intent) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || Number(b.item.favorite) - Number(a.item.favorite));

  const fallback = scored.length === 0;
  const ranked = fallback
    ? pool
      .slice()
      .sort((a, b) => Number(b.favorite) - Number(a.favorite) || String(a.name).localeCompare(String(b.name), "zh-CN"))
      .map((item) => ({
        item,
        score: 0,
        reasons: item.favorite ? ["没有关键词命中,按收藏偏好推荐"] : ["没有关键词命中,按库内顺序推荐"],
        matchedTokens: [],
      }))
    : scored;

  const picked = ranked.slice(0, limit);
  const rest = ranked.slice(limit, limit + 3).map((entry) => ({
    name: entry.item.name,
    category: entry.item.category,
    recipeType: entry.item.recipeType || "visual",
    score: entry.score,
  }));
  const matchedTokens = Array.from(new Set(ranked.flatMap((entry) => entry.matchedTokens)));
  const unmatchedTokens = tokens
    .filter((token) => !matchedTokens.includes(token))
    .filter((token) => token.length >= 3)
    .slice(0, 8);

  return {
    intent: String(intent || "").trim(),
    tokens,
    filters: { kind, category, favoritesOnly },
    fallback,
    summary: {
      pool: poolSize,
      available: pool.length,
      matched: scored.length,
      filtered,
    },
    items: picked.map((entry) => ({
      id: entry.item.id,
      name: entry.item.name,
      category: entry.item.category,
      recipeType: entry.item.recipeType || "visual",
      packageName: entry.item.packageName,
      packageId: entry.item.packageId,
      templatePath: entry.item.templatePath,
      description: entry.item.description,
      requiredFields: entry.item.requiredFields || [],
      tags: entry.item.tags || [],
      favorite: Boolean(entry.item.favorite),
      score: entry.score,
      reasons: entry.reasons,
    })),
    alternatives: rest,
    unmatchedTokens,
  };
}

export function formatRecommendation(result) {
  const filters = [];
  if (result.filters.kind) filters.push(`类型=${result.filters.kind}`);
  if (result.filters.category) filters.push(`分类=${result.filters.category}`);
  if (result.filters.favoritesOnly) filters.push("只看收藏");
  const lines = [
    `配方推荐 · ${result.intent || "未指定意图"}${filters.length ? ` · ${filters.join(" · ")}` : ""}`,
    result.fallback
      ? "没有关键词命中,以下是按收藏与库内顺序给出的备选,可能需要放宽描述或直接浏览配方库。"
      : `从 ${result.summary.available} 个候选里选出 ${result.items.length} 个。`,
    "",
  ];
  result.items.forEach((item, index) => {
    lines.push(`${index + 1}. ${item.name} · ${item.category} · ${item.recipeType === "structure" ? "结构型" : "视觉型"}${item.favorite ? " ★" : ""}`);
    lines.push(`   - 为什么:${item.reasons.join(";") || "综合匹配"}`);
    if (item.description) lines.push(`   - ${String(item.description).slice(0, 120)}`);
    lines.push(`   - id:\`${item.id}\``);
    if (item.templatePath) lines.push(`   - 模板:\`${item.templatePath}\``);
    if (item.requiredFields.length) lines.push(`   - 必填字段:${item.requiredFields.join("、")}`);
    lines.push("");
  });
  if (result.alternatives.length) {
    lines.push(`次选:${result.alternatives.map((item) => `${item.name}(${item.category}/${item.score})`).join("、")}`);
  }
  const dropped = Object.entries(result.summary.filtered).filter(([, count]) => count > 0);
  if (dropped.length) {
    lines.push(`已排除:${dropped.map(([key, count]) => `${key === "kind" ? "类型不符" : key === "category" ? "分类不符" : "未收藏"} ${count}`).join("、")}`);
  }
  if (result.unmatchedTokens.length) {
    lines.push(`未命中的描述词:${result.unmatchedTokens.join("、")}`);
  }
  lines.push("");
  lines.push("下一步:用 `get_recipe_card` 读取单个配方,或把多个 id 交给 `get_recipe_reference`。");
  return lines.join("\n").slice(0, 8000);
}
