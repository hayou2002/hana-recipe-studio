import fs from "node:fs";
import path from "node:path";
import { CATEGORIES, LEGACY_CATEGORY_MAP, classify } from "./catalog.js";

function normalizeCategory(value) {
  const text = String(value || "").trim();
  return LEGACY_CATEGORY_MAP[text] || text;
}

const TAXONOMY_VERSION = 4;
const BUILTIN_CATEGORIES = new Set(CATEGORIES);
const LEGACY_CATEGORIES = new Set(Object.keys(LEGACY_CATEGORY_MAP));

function readJson(file, fallback) {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    return value && typeof value === "object" ? value : fallback;
  } catch {
    return fallback;
  }
}

function atomicWrite(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, file);
}

export function createPreferencesStore(dataDir) {
  const file = path.join(dataDir, "preferences.json");

  function read() {
    const data = readJson(file, {});
    return {
      version: 3,
      taxonomyVersion: Number.isFinite(Number(data.taxonomyVersion)) ? Number(data.taxonomyVersion) : 1,
      favorites: data.favorites && typeof data.favorites === "object" ? data.favorites : {},
      organized: data.organized && typeof data.organized === "object" ? data.organized : {},
      categories: Array.isArray(data.categories)
        ? Array.from(new Set(data.categories.map((item) => normalizeCategory(item)).filter(Boolean))).slice(0, 40)
        : [],
      categoryOrder: Array.isArray(data.categoryOrder)
        ? Array.from(new Set(data.categoryOrder.map((item) => normalizeCategory(item)).filter(Boolean))).slice(0, 80)
        : [],
      hiddenCategories: Array.isArray(data.hiddenCategories)
        ? Array.from(new Set(data.hiddenCategories.map((item) => normalizeCategory(item)).filter(Boolean))).slice(0, 20)
        : [],
      updatedAt: typeof data.updatedAt === "string" ? data.updatedAt : "",
    };
  }

  function write(data) {
    const next = {
      version: 3,
      taxonomyVersion: Number.isFinite(Number(data.taxonomyVersion)) ? Number(data.taxonomyVersion) : TAXONOMY_VERSION,
      favorites: data.favorites || {},
      organized: data.organized || {},
      categories: Array.isArray(data.categories) ? data.categories : [],
      categoryOrder: Array.isArray(data.categoryOrder) ? data.categoryOrder : [],
      hiddenCategories: Array.isArray(data.hiddenCategories) ? data.hiddenCategories : [],
      updatedAt: new Date().toISOString(),
    };
    atomicWrite(file, next);
    return next;
  }

  function update(mutator) {
    const current = read();
    const next = mutator({
      favorites: { ...current.favorites },
      organized: { ...current.organized },
      categories: [...current.categories],
      categoryOrder: [...current.categoryOrder],
      hiddenCategories: [...current.hiddenCategories],
      taxonomyVersion: current.taxonomyVersion,
    });
    return write(next || current);
  }

  return { file, read, write, update };
}

export function mergeItem(item, preferences) {
  const fav = preferences.favorites[item.id] || null;
  const org = preferences.organized[item.id] || null;
  return {
    ...item,
    name: org?.name || item.name,
    description: org?.description || item.description,
    category: normalizeCategory(org?.category) || item.category,
    tags: Array.isArray(org?.tags) ? org.tags : item.tags,
    favorite: Boolean(fav),
    favoriteNote: fav?.note || "",
    favoriteCategory: fav?.category || "",
    favoriteAt: fav?.at || "",
    repairPreview: org?.repairPreview !== false,
    organizedAt: org?.updatedAt || "",
    translatedAt: org?.translatedAt || "",
  };
}

export function mergeCatalog(catalog, preferences) {
  const items = catalog.items.map((item) => mergeItem(item, preferences));
  const favorites = items.filter((item) => item.favorite).length;
  const issues = items.filter((item) => item.status !== "ok").length;
  const builtIns = Array.isArray(catalog.stats?.categories) ? catalog.stats.categories : [];
  const categories = orderedCategoryList(preferences, builtIns);
  return {
    ...catalog,
    items,
    categories,
    customCategories: Array.isArray(preferences.categories) ? preferences.categories : [],
    hiddenCategories: Array.isArray(preferences.hiddenCategories) ? preferences.hiddenCategories : [],
    stats: {
      ...catalog.stats,
      categories,
      favorites,
      issues,
    },
  };
}

export function orderedCategoryList(preferences, builtIns = []) {
  const all = Array.from(new Set([...builtIns, ...(preferences.categories || [])]));
  const hidden = new Set(preferences.hiddenCategories || []);
  const known = new Set(all.filter((category) => category === "其他" || !hidden.has(category)));
  const ordered = [];
  for (const category of preferences.categoryOrder || []) {
    if (known.has(category) && !ordered.includes(category)) ordered.push(category);
  }
  for (const category of all) {
    if (known.has(category) && !ordered.includes(category)) ordered.push(category);
  }
  return ordered;
}

export function migratePreferences(store) {
  const current = store.read();
  if (current.taxonomyVersion >= TAXONOMY_VERSION) return current;
  store.update((data) => {
    for (const record of Object.values(data.organized || {})) {
      if (!record) continue;
      const category = String(record.category || "").trim();
      const custom = category && !BUILTIN_CATEGORIES.has(category) && !LEGACY_CATEGORIES.has(category);
      if (custom) {
        record.category = normalizeCategory(category);
      } else {
        record.category = classify(`${record.name || ""} ${record.description || ""} ${(record.tags || []).join(" ")}`);
      }
    }
    for (const record of Object.values(data.favorites || {})) {
      if (!record) continue;
      const category = String(record.category || "").trim();
      const custom = category && !BUILTIN_CATEGORIES.has(category) && !LEGACY_CATEGORIES.has(category);
      if (custom) {
        record.category = normalizeCategory(category);
      } else {
        record.category = LEGACY_CATEGORY_MAP[category] || classify(`${record.note || ""} ${record.category || ""}`);
      }
    }
    data.categories = Array.from(new Set(
      (data.categories || [])
        .map((category) => normalizeCategory(category))
        .filter((category) => category && !BUILTIN_CATEGORIES.has(category)),
    )).slice(0, 40);
    const allowed = new Set([...CATEGORIES, ...data.categories]);
    data.categoryOrder = Array.from(new Set(
      (data.categoryOrder || [])
        .map((category) => normalizeCategory(category))
        .filter((category) => allowed.has(category)),
    )).slice(0, 80);
    data.hiddenCategories = Array.from(new Set(
      (data.hiddenCategories || [])
        .map((category) => normalizeCategory(category))
        .filter((category) => category && category !== "其他"),
    )).slice(0, 20);
    data.taxonomyVersion = TAXONOMY_VERSION;
    return data;
  });
  return store.read();
}

export function addCategory(store, value) {
  const name = String(value || "").trim().replace(/\s+/g, " ").slice(0, 24);
  if (!name) throw new Error("分类名称不能为空");
  store.update((data) => {
    const hidden = Array.isArray(data.hiddenCategories) ? data.hiddenCategories : [];
    if (hidden.some((entry) => entry.toLowerCase() === name.toLowerCase())) {
      data.hiddenCategories = hidden.filter((entry) => entry.toLowerCase() !== name.toLowerCase());
      if (!data.categoryOrder.some((entry) => entry.toLowerCase() === name.toLowerCase())) {
        data.categoryOrder = [...data.categoryOrder, name].slice(0, 80);
      }
      return data;
    }
    const existing = Array.isArray(data.categories) ? data.categories : [];
    if (!existing.some((entry) => entry.toLowerCase() === name.toLowerCase())) {
      data.categories = [...existing, name].slice(0, 40);
    }
    const order = Array.isArray(data.categoryOrder) ? data.categoryOrder : [];
    if (!order.some((entry) => entry.toLowerCase() === name.toLowerCase())) {
      data.categoryOrder = [...order, name].slice(0, 80);
    }
    return data;
  });
  return store.read().categories;
}

export function reorderCategories(store, order) {
  const next = Array.isArray(order) ? order.map((item) => String(item || "").trim()).filter(Boolean) : [];
  store.update((data) => {
    data.categoryOrder = Array.from(new Set(next)).slice(0, 80);
    return data;
  });
  return store.read().categoryOrder;
}

export function renameCategory(store, from, to) {
  const source = String(from || "").trim();
  const target = String(to || "").trim().replace(/\s+/g, " ").slice(0, 24);
  if (!source || !target) throw new Error("分类名称不能为空");
  store.update((data) => {
    if (!data.categories.includes(source)) throw new Error("内置分类不能重命名");
    data.categories = data.categories.map((entry) => entry === source ? target : entry);
    data.categoryOrder = (data.categoryOrder || []).map((entry) => entry === source ? target : entry);
    for (const org of Object.values(data.organized || {})) {
      if (org && org.category === source) org.category = target;
    }
    for (const fav of Object.values(data.favorites || {})) {
      if (fav && fav.category === source) fav.category = target;
    }
    return data;
  });
  return store.read();
}

export function removeCategory(store, value) {
  const name = String(value || "").trim();
  if (!name) throw new Error("分类名称不能为空");
  if (name === "其他") throw new Error("「其他」需要保留");
  store.update((data) => {
    const custom = data.categories.includes(name);
    if (custom) {
      data.categories = data.categories.filter((entry) => entry !== name);
      data.categoryOrder = (data.categoryOrder || []).filter((entry) => entry !== name);
    } else if (BUILTIN_CATEGORIES.has(name)) {
      data.hiddenCategories = Array.from(new Set([...(data.hiddenCategories || []), name]));
      data.categoryOrder = (data.categoryOrder || []).filter((entry) => entry !== name);
    } else {
      throw new Error("分类不存在");
    }
    for (const org of Object.values(data.organized || {})) {
      if (org && org.category === name) org.category = "其他";
    }
    for (const fav of Object.values(data.favorites || {})) {
      if (fav && fav.category === name) fav.category = "其他";
    }
    return data;
  });
  return store.read();
}

export function restoreCategory(store, value) {
  const name = String(value || "").trim();
  if (!name) throw new Error("分类名称不能为空");
  store.update((data) => {
    data.hiddenCategories = (data.hiddenCategories || []).filter((entry) => entry !== name);
    if (!data.categoryOrder.some((entry) => entry === name)) {
      data.categoryOrder = [...(data.categoryOrder || []), name].slice(0, 80);
    }
    return data;
  });
  return store.read();
}

export function setFavorite(store, id, patch) {
  return store.update((data) => {
    const current = data.favorites[id] || {};
    const enabled = patch?.favorite !== false;
    if (!enabled) {
      delete data.favorites[id];
      return data;
    }
    data.favorites[id] = {
      category: String(patch?.category ?? current.category ?? "").slice(0, 40),
      tags: Array.isArray(patch?.tags)
        ? patch.tags.map(String).slice(0, 12)
        : Array.isArray(current.tags) ? current.tags : [],
      note: String(patch?.note ?? current.note ?? "").slice(0, 300),
      at: current.at || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    return data;
  });
}

export function setOrganized(store, id, patch) {
  return store.update((data) => {
    const current = data.organized[id] || {};
    const next = {
      name: String(patch?.name ?? current.name ?? "").trim().slice(0, 120),
      description: String(patch?.description ?? current.description ?? "").trim().slice(0, 500),
      category: normalizeCategory(String(patch?.category ?? current.category ?? "").trim().slice(0, 40)),
      tags: Array.isArray(patch?.tags)
        ? patch.tags.map(String).map((tag) => tag.trim()).filter(Boolean).slice(0, 12)
        : Array.isArray(current.tags) ? current.tags : [],
      repairPreview: patch?.repairPreview !== undefined
        ? patch.repairPreview !== false
        : current.repairPreview !== false,
      translatedAt: patch?.translatedAt || current.translatedAt || "",
      updatedAt: new Date().toISOString(),
    };
    if (!next.name) delete next.name;
    if (!next.description) delete next.description;
    if (!next.category) delete next.category;
    if (!next.tags.length) delete next.tags;
    data.organized[id] = next;
    return data;
  });
}

export function clearPreferences(store) {
  const current = store.read();
  return store.write({ ...current, favorites: {}, organized: {} });
}
