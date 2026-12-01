import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineApp } from "./sdk/app-contract/server-client.js";
import { CATEGORIES, categoryOf, isValidId } from "./lib/catalog.js";
import { createRecipeWorker } from "./lib/recipe-worker-client.js";
import { addCategory, createPreferencesStore, mergeCatalog, mergeItem, migratePreferences, orderedCategoryList, removeCategory, renameCategory, reorderCategories, restoreCategory, setFavorite, setOrganized } from "./lib/store.js";
import { aiOrganize, localOrganize } from "./lib/organize.js";
import { buildReferenceMarkdown, buildToolRecipe } from "./lib/reference.js";
import { formatRecommendation, normalizeKind, recommendRecipes } from "./lib/recommend.js";

export const name = "recipe-studio";

const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
const HANA_HOME = path.resolve(APP_DIR, "..", "..");
const RECIPES_DIR = process.env.HANA_RECIPES_DIR
  ? path.resolve(process.env.HANA_RECIPES_DIR)
  : path.join(HANA_HOME, "recipes");
const DATA_DIR = path.join(HANA_HOME, "app-data", "recipe-studio");

const CATALOG_TTL_MS = 8_000;
let catalogCache = null;
let catalogCacheAt = 0;
let catalogLoad = null;
const previewCache = new Map();
const recipeWorker = createRecipeWorker({ appDir: APP_DIR, recipesDir: RECIPES_DIR });

function textResult(text, details) {
  return { content: [{ type: "text", text }], ...(details ? { details } : {}) };
}

function ensureDataDir() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch {
    // The host will surface a write failure when preferences are saved.
  }
}

async function readCatalog(force = false) {
  const now = Date.now();
  if (!force && catalogCache && now - catalogCacheAt < CATALOG_TTL_MS) return catalogCache;
  if (catalogLoad) return catalogLoad;
  const refresh = force || !catalogCache || now - catalogCacheAt >= CATALOG_TTL_MS;
  const load = recipeWorker.request("catalog", { refresh }).then((next) => {
    catalogCache = next;
    catalogCacheAt = Date.now();
    previewCache.clear();
    return next;
  }).finally(() => {
    if (catalogLoad === load) catalogLoad = null;
  });
  catalogLoad = load;
  return load;
}

function findItem(catalog, id) {
  if (!isValidId(id)) return null;
  return catalog.items.find((item) => item.id === id) || null;
}

async function previewTextFor(item) {
  if (!item.templatePath) return item.description || "";
  try {
    const result = await recipeWorker.request("text", { id: item.id });
    return result?.text || item.description || "";
  } catch {
    return item.description || "";
  }
}

function itemPayload(item, preferences) {
  return mergeItem(item, preferences);
}

function pickIds(value, max = 80) {
  return Array.from(new Set(
    (Array.isArray(value) ? value : []).map(String).filter(isValidId),
  )).slice(0, max);
}

async function currentItems(store) {
  const catalog = await readCatalog();
  const preferences = store.read();
  return { catalog, preferences, merged: mergeCatalog(catalog, preferences) };
}

function categoryState(store) {
  const preferences = store.read();
  return {
    categories: orderedCategoryList(preferences, CATEGORIES),
    customCategories: preferences.categories,
    hiddenCategories: preferences.hiddenCategories,
  };
}

async function cachePreview(item, repair, compact = false) {
  const key = `${item.id}|${item.sourceHash}|${repair ? 1 : 0}|${compact ? 1 : 0}`;
  if (previewCache.has(key)) return previewCache.get(key);
  const result = await recipeWorker.request("preview", { id: item.id, repair, compact });
  if (previewCache.size > 90) previewCache.clear();
  previewCache.set(key, result);
  return result;
}

async function organizeItems(sdk, store, ids, mode) {
  const { catalog, merged } = await currentItems(store);
  const targetIds = ids.length ? ids : merged.items.map((item) => item.id);
  const selected = targetIds
    .map((id) => catalog.items.find((item) => item.id === id))
    .filter(Boolean)
    .map((item) => ({ ...item, ...mergeItem(item, store.read()) }));

  if (!selected.length) return { updated: [], warnings: [], mode };

  const categories = orderedCategoryList(store.read(), CATEGORIES);
  let results = [];
  let errors = [];
  let models = [];
  if (mode === "auto") {
    try {
      const enriched = await Promise.all(selected.map(async (item) => ({ ...item, previewText: await previewTextFor(item) })));
      const attempted = await aiOrganize(sdk, enriched, { categories });
      results = attempted.results;
      errors = attempted.errors;
      models = attempted.models || [];
    } catch (error) {
      errors = [String(error?.message || error)];
    }
  }
  if (!results.length) {
    results = selected.map((item) => localOrganize(item, { customCategories: store.read().categories }));
  }

  for (const result of results) {
    if (!result?.id) continue;
    setOrganized(store, result.id, {
      name: result.name,
      description: result.description,
      category: categoryOf(result.category, selected.find((item) => item.id === result.id)?.category, categories),
      tags: result.tags,
      translatedAt: result.translatedAt || "",
    });
  }

  const after = (await currentItems(store)).merged;
  const updated = results
    .map((result) => after.items.find((item) => item.id === result.id))
    .filter(Boolean);
  const aiCount = results.filter((result) => Boolean(result.translatedAt)).length;
  return {
    updated,
    warnings: errors.length
      ? [`${aiCount ? `已用模型整理 ${aiCount} 个,其余改用` : "暂时连不上整理模型,已用"}本地规则:${errors[0].slice(0, 160)}`]
      : [],
    mode: errors.length && !aiCount ? "local" : mode,
    aiCount,
    models,
  };
}

function filterForTool(items, args) {
  const query = String(args?.query || "").trim().toLowerCase();
  const category = String(args?.category || "").trim();
  const type = normalizeKind(args?.type);
  const favoritesOnly = args?.favoritesOnly === true;
  const limit = Math.max(1, Math.min(Number(args?.limit) || 30, 80));
  return items
    .filter((item) => !favoritesOnly || item.favorite)
    .filter((item) => !category || item.category === category)
    .filter((item) => !type || (item.recipeType || "visual") === type)
    .filter((item) => {
      if (!query) return true;
      return [
        item.name,
        item.originalName,
        item.description,
        item.packageName,
        item.packageId,
        item.templatePath,
        ...(item.keywords || []),
        ...(item.tags || []),
      ].join(" ").toLowerCase().includes(query);
    })
    .slice(0, limit);
}

export default defineApp(async (sdk) => {
  ensureDataDir();
  const store = createPreferencesStore(DATA_DIR);
  try {
    migratePreferences(store);
  } catch (error) {
    await sdk.logger.warn(`recipe taxonomy migration failed: ${String(error?.message || error)}`).catch(() => {});
  }
  let catalog = { packages: [], items: [], stats: { packages: 0, items: 0, favorites: 0, issues: 0, categories: CATEGORIES } };
  void readCatalog(true).then((next) => {
    catalog = next;
  }).catch(async (error) => {
    await sdk.logger.warn(`recipe catalog is not ready: ${String(error?.message || error)}`).catch(() => {});
  });

  await sdk.routes.register((app) => {
    app.get("/state", async (c) => {
      try {
        const { merged } = await currentItems(store);
        return c.json({
          ok: true,
          ...merged,
          meta: {
            app: "recipe-studio",
            source: "HANA recipes",
            refreshedAt: new Date().toISOString(),
          },
        });
      } catch (error) {
        return c.json({ ok: false, error: String(error?.message || error) }, 500);
      }
    });

    app.get("/preview", async (c) => {
      try {
        const id = String(c.req.query("id") || "");
        const { catalog: fresh, preferences } = await currentItems(store);
        const item = findItem(fresh, id);
        if (!item) return c.json({ ok: false, error: "配方不存在" }, 404);
        const merged = mergeItem(item, preferences);
        const repairParam = c.req.query("repair");
        const repair = repairParam === "0" ? false : repairParam === "1" ? true : merged.repairPreview;
        const compact = c.req.query("thumb") === "1";
        const result = await cachePreview(item, repair, compact);
        return c.json({ ok: true, ...result, id, repair, compact });
      } catch (error) {
        return c.json({ ok: false, error: String(error?.message || error) }, 500);
      }
    });

    app.post("/favorite", async (c) => {
      let body = {};
      try {
        body = await c.req.json();
      } catch {
        return c.json({ ok: false, error: "请求不是有效 JSON" }, 400);
      }
      const id = String(body?.id || "");
      const { catalog: fresh } = await currentItems(store);
      if (!findItem(fresh, id)) return c.json({ ok: false, error: "配方不存在" }, 404);
      setFavorite(store, id, {
        favorite: body?.favorite !== false,
        category: body?.category,
        tags: body?.tags,
        note: body?.note,
      });
      const after = await currentItems(store);
      return c.json({ ok: true, item: itemPayload(findItem(after.catalog, id), after.preferences) });
    });

    app.post("/item", async (c) => {
      let body = {};
      try {
        body = await c.req.json();
      } catch {
        return c.json({ ok: false, error: "请求不是有效 JSON" }, 400);
      }
      const id = String(body?.id || "");
      const { catalog: fresh } = await currentItems(store);
      if (!findItem(fresh, id)) return c.json({ ok: false, error: "配方不存在" }, 404);
      if (body?.favorite !== undefined) {
        setFavorite(store, id, {
          favorite: body.favorite !== false,
          category: body.favoriteCategory,
          note: body.favoriteNote,
        });
      }
      const patch = {};
      for (const key of ["name", "description", "category", "tags", "repairPreview", "translatedAt"]) {
        if (body?.[key] !== undefined) patch[key] = body[key];
      }
      if (patch.category) patch.category = categoryOf(patch.category, "其他", orderedCategoryList(store.read(), CATEGORIES));
      if (Object.keys(patch).length) setOrganized(store, id, patch);
      const after = await currentItems(store);
      return c.json({ ok: true, item: itemPayload(findItem(after.catalog, id), after.preferences) });
    });

    app.post("/organize", async (c) => {
      let body = {};
      try {
        body = await c.req.json();
      } catch {
        return c.json({ ok: false, error: "请求不是有效 JSON" }, 400);
      }
      const ids = pickIds(body?.ids);
      const mode = body?.mode === "local" ? "local" : "auto";
      try {
        const result = await organizeItems(sdk, store, ids, mode);
        return c.json({ ok: true, ...result });
      } catch (error) {
        return c.json({ ok: false, error: String(error?.message || error) }, 500);
      }
    });

    app.post("/category", async (c) => {
      let body = {};
      try {
        body = await c.req.json();
      } catch {
        return c.json({ ok: false, error: "请求不是有效 JSON" }, 400);
      }
      try {
        addCategory(store, body?.name);
        const name = String(body?.name || "").trim().replace(/\s+/g, " ").slice(0, 24);
        return c.json({ ok: true, ...categoryState(store), category: name });
      } catch (error) {
        return c.json({ ok: false, error: String(error?.message || error) }, 400);
      }
    });

    app.post("/category-order", async (c) => {
      let body = {};
      try {
        body = await c.req.json();
      } catch {
        return c.json({ ok: false, error: "请求不是有效 JSON" }, 400);
      }
      try {
        const known = new Set(orderedCategoryList(store.read(), CATEGORIES));
        const order = (Array.isArray(body?.categories) ? body.categories : []).map(String).filter((item) => known.has(item));
        reorderCategories(store, order);
        return c.json({ ok: true, ...categoryState(store) });
      } catch (error) {
        return c.json({ ok: false, error: String(error?.message || error) }, 400);
      }
    });

    app.post("/category-rename", async (c) => {
      let body = {};
      try {
        body = await c.req.json();
      } catch {
        return c.json({ ok: false, error: "请求不是有效 JSON" }, 400);
      }
      try {
        const to = String(body?.to || "").trim();
        renameCategory(store, body?.from, to);
        const after = await currentItems(store);
        return c.json({
          ok: true,
          ...categoryState(store),
          items: after.merged.items.filter((item) => item.category === to),
        });
      } catch (error) {
        return c.json({ ok: false, error: String(error?.message || error) }, 400);
      }
    });

    app.post("/category-delete", async (c) => {
      let body = {};
      try {
        body = await c.req.json();
      } catch {
        return c.json({ ok: false, error: "请求不是有效 JSON" }, 400);
      }
      try {
        removeCategory(store, body?.name);
        const after = await currentItems(store);
        return c.json({
          ok: true,
          ...categoryState(store),
          items: after.merged.items.filter((item) => item.category === "其他"),
        });
      } catch (error) {
        return c.json({ ok: false, error: String(error?.message || error) }, 400);
      }
    });

    app.post("/category-restore", async (c) => {
      let body = {};
      try {
        body = await c.req.json();
      } catch {
        return c.json({ ok: false, error: "请求不是有效 JSON" }, 400);
      }
      try {
        restoreCategory(store, body?.name);
        return c.json({ ok: true, ...categoryState(store) });
      } catch (error) {
        return c.json({ ok: false, error: String(error?.message || error) }, 400);
      }
    });

    app.post("/bulk-category", async (c) => {
      let body = {};
      try {
        body = await c.req.json();
      } catch {
        return c.json({ ok: false, error: "请求不是有效 JSON" }, 400);
      }
      const ids = pickIds(body?.ids);
      if (!ids.length) return c.json({ ok: false, error: "没有选中配方" }, 400);
      const name = String(body?.category || "").trim();
      if (!name) return c.json({ ok: false, error: "请选择分类" }, 400);
      try {
        if (!CATEGORIES.includes(name)) addCategory(store, name);
        const { catalog: fresh } = await currentItems(store);
        const available = new Set([...CATEGORIES, ...store.read().categories]);
        if (!available.has(name)) return c.json({ ok: false, error: "分类名称无效" }, 400);
        for (const id of ids) {
          if (findItem(fresh, id)) setOrganized(store, id, { category: name });
        }
        const after = await currentItems(store);
        return c.json({
          ok: true,
          category: name,
          ...categoryState(store),
          items: ids.map((id) => findItem(after.catalog, id)).filter(Boolean).map((item) => itemPayload(item, after.preferences)),
        });
      } catch (error) {
        return c.json({ ok: false, error: String(error?.message || error) }, 400);
      }
    });

    app.post("/repair", async (c) => {
      let body = {};
      try {
        body = await c.req.json();
      } catch {
        return c.json({ ok: false, error: "请求不是有效 JSON" }, 400);
      }
      const ids = pickIds(body?.ids);
      const enabled = body?.enabled !== false;
      const { catalog: fresh } = await currentItems(store);
      for (const id of ids) {
        if (findItem(fresh, id)) setOrganized(store, id, { repairPreview: enabled });
      }
      const after = await currentItems(store);
      return c.json({
        ok: true,
        items: ids.map((id) => findItem(after.catalog, id)).filter(Boolean).map((item) => itemPayload(item, after.preferences)),
      });
    });

    app.post("/reference", async (c) => {
      let body = {};
      try {
        body = await c.req.json();
      } catch {
        return c.json({ ok: false, error: "请求不是有效 JSON" }, 400);
      }
      const ids = pickIds(body?.ids);
      const { merged } = await currentItems(store);
      const selected = ids.map((id) => merged.items.find((item) => item.id === id)).filter(Boolean);
      if (!selected.length) return c.json({ ok: false, error: "没有选中配方" }, 400);
      return c.json({
        ok: true,
        count: selected.length,
        markdown: buildReferenceMarkdown(selected, { intent: body?.intent }),
      });
    });

    app.post("/rescan", async (c) => {
      const next = await readCatalog(true);
      return c.json({ ok: true, stats: next.stats });
    });

    app.get("/health", async (c) => {
      try {
        const health = await recipeWorker.request("health");
        return c.json({ ok: true, ...health, cachedItems: catalog.items.length });
      } catch (error) {
        return c.json({ ok: false, error: String(error?.message || error) }, 500);
      }
    });
  });

  await sdk.tools.register({
    name: "list_recipe_cards",
    description: "列出配方工坊的 Hana 配方。生成卡片、网页或前端设计前先调用;已收藏配方排在最前,并标出必填字段、模板路径和预览问题。",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "按名称、标签、配方包或模板路径搜索。" },
        category: { type: "string", description: "只看一个分类;可用内置分类或用户在配方工坊创建的自定义分类。" },
        type: { type: "string", enum: ["visual", "structure"], description: "visual 是视觉与界面配方;structure 是架构、数据流、时序、ER 等结构型配方。" },
        favoritesOnly: { type: "boolean", description: "只返回已收藏的偏好配方。" },
        limit: { type: "integer", minimum: 1, maximum: 80, description: "最多返回多少条,默认 30。" },
      },
      additionalProperties: false,
    },
    sessionPermission: { readOnly: true },
    execute: async (args) => {
      const { merged } = await currentItems(store);
      const items = filterForTool(
        [...merged.items].sort((a, b) => Number(b.favorite) - Number(a.favorite)),
        args,
      ).map((item) => ({
        id: item.id,
        name: item.name,
        category: item.category,
        recipeType: item.recipeType || "visual",
        description: item.description,
        package: item.packageName,
        template: item.templatePath,
        requiredFields: item.requiredFields,
        tags: item.tags,
        favorite: item.favorite,
        status: item.status,
      }));
      return textResult(
        items.length ? JSON.stringify({ items, total: merged.items.length }, null, 2) : "没有匹配的配方。",
        { items },
      );
    },
  });

  await sdk.tools.register({
    name: "get_recipe_card",
    description: "按 id 读取一个配方的完整引用信息、模板路径、必填字段和推荐 show_card 调用。需要复用某个配方时使用。",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "list_recipe_cards 返回的配方 id。" },
      },
      required: ["id"],
      additionalProperties: false,
    },
    sessionPermission: { readOnly: true },
    execute: async (args) => {
      const { merged } = await currentItems(store);
      const item = merged.items.find((entry) => entry.id === String(args?.id || ""));
      if (!item) return textResult("没有找到这个配方。请先用 list_recipe_cards 获取有效 id。");
      return textResult(buildToolRecipe(item), { item });
    },
  });

  await sdk.tools.register({
    name: "get_recipe_reference",
    description: "把多个配方整理成一份可直接用于设计的参考清单。用户要求引用、参考、复用配方来生成网页或卡片时调用。",
    parameters: {
      type: "object",
      properties: {
        ids: {
          type: "array",
          minItems: 1,
          maxItems: 12,
          items: { type: "string" },
          description: "要引用的配方 id。",
        },
        intent: { type: "string", description: "这次设计任务的目标,例如周报页面、产品落地页、卡片。" },
      },
      required: ["ids"],
      additionalProperties: false,
    },
    sessionPermission: { readOnly: true },
    execute: async (args) => {
      const { merged } = await currentItems(store);
      const selected = pickIds(args?.ids, 12)
        .map((id) => merged.items.find((item) => item.id === id))
        .filter(Boolean);
      if (!selected.length) return textResult("没有找到可引用的配方。请先调用 list_recipe_cards。");
      return textResult(buildReferenceMarkdown(selected, { intent: args?.intent }), { items: selected });
    },
  });

  await sdk.tools.register({
    name: "recommend_recipes",
    description: "用一句任务描述挑选 1-8 个最合适的 Hana 配方,并说明为什么选它、排除了什么。需要做卡片、网页、界面,或系统架构图、数据流、时序图、ER 图时先调用;拿到 id 后再用 get_recipe_card 或 get_recipe_reference。",
    parameters: {
      type: "object",
      properties: {
        intent: { type: "string", description: "这次要做的东西,例如「微服务订单系统的数据流架构图」「季度复盘数据看板」「深色科技风落地页」。" },
        limit: { type: "integer", minimum: 1, maximum: 8, description: "返回几个候选,默认 3。" },
        type: { type: "string", enum: ["visual", "structure", "any"], description: "只看视觉型或结构型配方;any 为不限,默认 any。" },
        category: { type: "string", description: "限定一个分类,例如「架构与流程」。" },
        favoritesOnly: { type: "boolean", description: "只在已收藏的配方里挑。" },
      },
      required: ["intent"],
      additionalProperties: false,
    },
    sessionPermission: { readOnly: true },
    execute: async (args) => {
      const { merged } = await currentItems(store);
      const result = recommendRecipes(merged.items, args?.intent, {
        limit: args?.limit,
        kind: args?.type === "any" ? "" : args?.type,
        category: args?.category,
        favoritesOnly: args?.favoritesOnly,
      });
      return textResult(formatRecommendation(result), result);
    },
  });

  await sdk.logger.info(`recipe-studio loaded: ${catalog.items.length} items from ${catalog.packages.length} packages`);
});
