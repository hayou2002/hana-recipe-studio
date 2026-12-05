import { hana } from "./sdk.js";
import { createCardKit } from "./hana-card.js";

const kit = createCardKit({
  route: "/api/apps/recipe-studio/routes",
  hana,
  errorText: "无法连接到配方工坊",
});

const $ = (id) => document.getElementById(id);
const PAGE_SIZE = 24;
const THUMB_STAGE_HEIGHT = 800;
const THUMB_FALLBACK_WIDTH = 760;
const FILTERS = [
  { id: "all", label: "全部" },
  { id: "favorite", label: "收藏" },
  { id: "todo", label: "待整理" },
  { id: "issues", label: "预览问题" },
];

const view = {
  data: null,
  query: "",
  filter: "all",
  category: "",
  packageId: "",
  selected: new Set(),
  limit: PAGE_SIZE,
  detailId: "",
  previews: new Map(),
  previewRequests: new Map(),
  cards: new Map(),
  detailPreviewKey: "",
  loading: false,
};

const UI_KEY = "recipe-studio:ui-v1";
const UI_DEFAULTS = {
  detailMode: "float",
  floatWidth: 820,
  floatHeight: 86,
};

function readUiSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(UI_KEY) || "{}");
    return {
      ...UI_DEFAULTS,
      ...saved,
      detailMode: ["float", "right"].includes(saved.detailMode) ? saved.detailMode : UI_DEFAULTS.detailMode,
    };
  } catch {
    return { ...UI_DEFAULTS };
  }
}

let ui = readUiSettings();

function saveUiSettings() {
  try {
    localStorage.setItem(UI_KEY, JSON.stringify(ui));
  } catch {
    // The panel still works for this run.
  }
}

function applyUiSettings() {
  document.documentElement.style.setProperty("--rs-float-width", `${ui.floatWidth}px`);
  document.documentElement.style.setProperty("--rs-float-height", `${ui.floatHeight}vh`);
  const widthLabel = $("floatWidthValue");
  const heightLabel = $("floatHeightValue");
  if (widthLabel) widthLabel.textContent = `${ui.floatWidth}px`;
  if (heightLabel) heightLabel.textContent = `${ui.floatHeight}vh`;
  if ($("floatWidth")) $("floatWidth").value = String(ui.floatWidth);
  if ($("floatHeight")) $("floatHeight").value = String(ui.floatHeight);
  if ($("detailMode")) $("detailMode").value = ui.detailMode;
  toggleFloatRows();
  updateSettingsPreview();
}

function toggleFloatRows() {
  const floating = ui.detailMode === "float";
  if ($("floatWidthRow")) $("floatWidthRow").hidden = !floating;
  if ($("floatHeightRow")) $("floatHeightRow").hidden = !floating;
}

function updateSettingsPreview() {
  const preview = $("settingsPreview");
  if (!preview) return;
  preview.dataset.mode = ui.detailMode;
  preview.style.setProperty("--preview-width", `${Math.min(92, Math.round((ui.floatWidth / 1200) * 100))}%`);
  preview.style.setProperty("--preview-height", `${Math.min(94, ui.floatHeight)}%`);
}

function detectHostChrome() {
  const hosted = window.parent !== window;
  const ua = navigator.userAgent || "";
  const platform = /Windows/i.test(ua) ? "win32" : /Macintosh|Mac OS X/i.test(ua) ? "darwin" : "other";
  const controlsWidth = hosted && platform === "win32" ? 150 : 0;
  const controlsLeft = hosted && platform === "darwin" ? 84 : 0;
  document.documentElement.dataset.hostPlatform = platform;
  document.documentElement.style.setProperty("--rs-window-controls-width", `${controlsWidth}px`);
  document.documentElement.style.setProperty("--rs-window-controls-left", `${controlsLeft}px`);
}

let interactiveRegionTimer = 0;
async function syncInteractiveRegions() {
  const tools = document.querySelector(".head-tools");
  if (!tools || typeof hana.surface?.setInteractiveRegions !== "function") return;
  window.clearTimeout(interactiveRegionTimer);
  interactiveRegionTimer = window.setTimeout(async () => {
    const regions = [];
    for (const button of tools.querySelectorAll(".icon-text-button, .refresh-button")) {
      if (button.disabled || button.hidden) continue;
      const rect = button.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      regions.push({
        x: Math.max(0, Math.round(rect.left - 3)),
        y: Math.max(0, Math.round(rect.top - 3)),
        width: Math.round(rect.width + 6),
        height: Math.round(rect.height + 6),
      });
    }
    try {
      await hana.surface.setInteractiveRegions(regions);
    } catch {
      // Older hosts or non-card surfaces keep the default hit behavior.
    }
  }, 80);
}

const pendingPreviews = new WeakMap();
const cardParts = new WeakMap();
const previewObserver = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const target = pendingPreviews.get(entry.target);
    previewObserver.unobserve(entry.target);
    if (target) loadThumbPreview(entry.target, target);
  }
}, { rootMargin: "320px 0px" });

const thumbScaleObserver = typeof ResizeObserver === "function"
  ? new ResizeObserver((entries) => {
    for (const entry of entries) {
      const box = entry.target;
      const width = entry.contentRect.width || box.clientWidth;
      const height = entry.contentRect.height || box.clientHeight;
      if (!width) continue;
      const pageWidth = Number(box.dataset.pageWidth) || THUMB_FALLBACK_WIDTH;
      const scale = width / pageWidth;
      box.style.setProperty("--rs-thumb-scale", scale.toFixed(4));
      box.classList.toggle("is-center-y", THUMB_STAGE_HEIGHT * scale <= height + 0.5);
    }
  })
  : null;

let confirmResolve = null;
let detailPreviewSeq = 0;

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined && text !== null) element.textContent = text;
  return element;
}

function splitTags(text) {
  return String(text || "")
    .split(/[,，;；]+/)
    .map((tag) => tag.trim())
    .filter(Boolean)
    .slice(0, 12);
}

let activeSelectMenu = "";
let activeSelectAnchor = null;

function closeSelectMenu() {
  if (activeSelectMenu) {
    activeSelectMenu.hidden = true;
    activeSelectMenu.remove();
  }
  if (activeSelectAnchor) activeSelectAnchor.setAttribute("aria-expanded", "false");
  activeSelectMenu = "";
  activeSelectAnchor = null;
}

function attachQuietScrollbar(element, idleMs = 700) {
  let timer = 0;
  element.addEventListener("scroll", () => {
    element.classList.add("is-scrolling");
    window.clearTimeout(timer);
    timer = window.setTimeout(() => element.classList.remove("is-scrolling"), idleMs);
  }, { passive: true });
}

function placeFloatingMenu(menu, anchor) {
  const rect = anchor.getBoundingClientRect();
  menu.style.width = `${Math.max(220, rect.width)}px`;
  menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - Math.max(220, rect.width) - 8))}px`;
  const below = rect.bottom + 6;
  const top = below + menu.offsetHeight > window.innerHeight - 10
    ? Math.max(10, rect.top - menu.offsetHeight - 6)
    : below;
  menu.style.top = `${top}px`;
}

async function ensureCategory(value) {
  const name = String(value || "").trim().replace(/\s+/g, " ");
  if (!name) throw new Error("分类名称不能为空");
  const existing = categoryList().find((entry) => String(entry).toLowerCase() === name.toLowerCase());
  if (existing) return existing;
  const result = await kit.post("/category", { name });
  if (!view.data) throw new Error("配方库还没加载完");
  view.data.categories = Array.isArray(result.categories) ? result.categories : [...categoryList(), name];
  if (Array.isArray(result.customCategories)) view.data.customCategories = result.customCategories;
  if (Array.isArray(result.hiddenCategories)) view.data.hiddenCategories = result.hiddenCategories;
  if (!view.data.customCategories) view.data.customCategories = [];
  if (!categoryList().some((entry) => entry.toLowerCase() === (result.category || name).toLowerCase())) {
    if (!view.data.customCategories.includes(result.category || name)) view.data.customCategories.push(result.category || name);
  }
  if (view.data.stats) view.data.stats.categories = view.data.categories;
  return result.category || name;
}

function renderMenuChoice(menu, text, selected, onPick) {
  const item = node("button", `rs-select-item${selected ? " is-selected" : ""}`, text);
  item.type = "button";
  item.setAttribute("role", "option");
  item.setAttribute("aria-selected", selected ? "true" : "false");
  item.addEventListener("click", () => onPick(text));
  menu.append(item);
}

function renderCreateRow(menu, label, onCreate) {
  if (!label || typeof onCreate !== "function") return;
  const add = node("button", "rs-select-create", label);
  add.type = "button";
  add.addEventListener("click", () => {
    const form = node("form", "rs-select-new");
    const input = document.createElement("input");
    input.type = "text";
    input.maxLength = 24;
    input.placeholder = "输入新分类名称";
    const submit = node("button", "rs-select-new-ok", "创建");
    submit.type = "submit";
    const cancel = node("button", "rs-select-new-cancel", "取消");
    cancel.type = "button";
    cancel.addEventListener("click", closeSelectMenu);
    form.append(input, submit, cancel);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name) return;
      setBusy(submit, true);
      try {
        const category = await onCreate(name);
        closeSelectMenu();
        await Promise.resolve(category);
      } catch (error) {
        kit.notify(String(error?.message || error), "", 5200);
        setBusy(submit, false);
      }
    });
    add.replaceWith(form);
    input.focus();
  });
  menu.append(add);
}

function openChoiceMenu(anchor, options, current, onPick, create = null) {
  closeSelectMenu();
  const menu = node("div", "rs-select-menu");
  menu.setAttribute("role", "listbox");
  document.body.append(menu);
  attachQuietScrollbar(menu);
  for (const option of options) {
    renderMenuChoice(menu, option, option === current, async (value) => {
      closeSelectMenu();
      await onPick(value);
    });
  }
  if (create) {
    renderCreateRow(menu, create.label, async (name) => {
      const value = await ensureCategory(name);
      await onPick(value);
      return value;
    });
  }
  activeSelectMenu = menu;
  activeSelectAnchor = anchor;
  anchor.setAttribute("aria-expanded", "true");
  placeFloatingMenu(menu, anchor);
}

const selectSyncers = new WeakMap();

function refreshCustomSelect(select) {
  const sync = selectSyncers.get(select);
  if (sync) sync();
}

function enhanceSelect(select, options = {}) {
  if (!select || select.dataset.rsEnhanced === "1") return;
  select.dataset.rsEnhanced = "1";
  const wrap = node("div", "rs-select");
  select.parentNode.insertBefore(wrap, select);
  wrap.append(select);
  select.hidden = true;
  const trigger = node("button", "rs-select-trigger");
  trigger.type = "button";
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  const label = node("span", "rs-select-label");
  const chevron = document.createElement("span");
  chevron.className = "rs-select-chevron";
  chevron.setAttribute("aria-hidden", "true");
  const chevronIcon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  chevronIcon.setAttribute("viewBox", "0 0 12 12");
  chevronIcon.setAttribute("fill", "none");
  chevronIcon.setAttribute("stroke", "currentColor");
  chevronIcon.setAttribute("stroke-width", "1.6");
  chevronIcon.setAttribute("stroke-linecap", "round");
  chevronIcon.setAttribute("stroke-linejoin", "round");
  const chevronPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
  chevronPath.setAttribute("d", "m3 4.5 3 3 3-3");
  chevronIcon.append(chevronPath);
  chevron.append(chevronIcon);
  trigger.append(label, chevron);
  wrap.append(trigger);
  const sync = () => {
    label.textContent = select.selectedOptions?.[0]?.textContent?.trim() || "请选择";
  };
  selectSyncers.set(select, sync);
  select.addEventListener("change", sync);
  trigger.addEventListener("click", () => {
    if (!activeSelectMenu || activeSelectMenu.hidden) {
      const menu = node("div", "rs-select-menu");
      menu.setAttribute("role", "listbox");
      document.body.append(menu);
      attachQuietScrollbar(menu);
      for (const option of select.options) {
        if (option.disabled) continue;
        renderMenuChoice(menu, option.textContent.trim(), option.value === select.value, async () => {
          select.value = option.value;
          select.dispatchEvent(new Event("change", { bubbles: true }));
          sync();
          closeSelectMenu();
        });
      }
      if (options.createLabel && typeof options.onCreate === "function") {
        renderCreateRow(menu, options.createLabel, async (name) => {
          const category = await options.onCreate(name);
          let match = [...select.options].find((option) => option.value === category || option.textContent.trim() === category);
          if (!match) {
            match = node("option", null, category);
            match.value = category;
            select.append(match);
          }
          if (match) {
            select.value = match.value;
            select.dispatchEvent(new Event("change", { bubbles: true }));
            sync();
          }
          return category;
        });
      }
      activeSelectMenu = menu;
      activeSelectAnchor = trigger;
      trigger.setAttribute("aria-expanded", "true");
      placeFloatingMenu(menu, trigger);
    } else {
      closeSelectMenu();
    }
  });
  sync();
}

function currentItem() {
  return recipeById(view.detailId);
}

function recipeById(id) {
  return view.data?.items.find((item) => item.id === id) || null;
}

function setStatus(tone, text) {
  const dot = $("statusDot");
  if (dot) dot.dataset.tone = tone;
  if (text) $("summary").textContent = text;
}

function setBusy(button, busy) {
  if (!button) return;
  button.disabled = busy;
  if (busy) button.setAttribute("aria-busy", "true");
  else button.removeAttribute("aria-busy");
}

function askConfirm({ title = "确认操作", body = "", confirmText = "确认", tone = "danger" } = {}) {
  const layer = $("confirmLayer");
  if (!layer) return Promise.resolve(window.confirm(body || title));
  if (confirmResolve) {
    confirmResolve(false);
    confirmResolve = null;
  }
  $("confirmTitle").textContent = title;
  $("confirmBody").textContent = body;
  const ok = $("confirmOk");
  ok.textContent = confirmText;
  ok.classList.toggle("danger", tone === "danger");
  ok.classList.toggle("primary", tone !== "danger");
  layer.hidden = false;
  window.setTimeout(() => ok.focus(), 20);
  return new Promise((resolve) => {
    confirmResolve = resolve;
  });
}

function closeConfirm(value) {
  const layer = $("confirmLayer");
  if (layer) layer.hidden = true;
  if (confirmResolve) {
    const resolve = confirmResolve;
    confirmResolve = null;
    resolve(value);
  }
}

function summarize() {
  if (!view.data) return;
  const items = view.data.items;
  const favorites = items.filter((item) => item.favorite).length;
  const issues = items.filter((item) => item.status !== "ok").length;
  $("statItems").textContent = String(items.length);
  $("statPackages").textContent = String(view.data.packages.length);
  $("statFavs").textContent = String(favorites);
  $("statIssues").textContent = String(issues);
  setStatus("ok", `${items.length} 个配方 · ${view.data.packages.length} 个配方包 · ${favorites} 个收藏${issues ? ` · ${issues} 个待修复` : ""}`);
}

function filteredItems() {
  if (!view.data) return [];
  const query = view.query.trim().toLowerCase();
  return view.data.items
    .filter((item) => {
      if (view.filter === "favorite" && !item.favorite) return false;
      if (view.filter === "todo" && item.organizedAt) return false;
      if (view.filter === "issues" && item.status === "ok") return false;
      if (view.category && item.category !== view.category) return false;
      if (view.packageId && item.packageId !== view.packageId) return false;
      if (query) {
        const haystack = [
          item.name,
          item.originalName,
          item.description,
          item.packageName,
          item.packageId,
          item.templatePath,
          ...(item.tags || []),
        ].join(" ").toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    })
    .sort((a, b) => Number(b.favorite) - Number(a.favorite) || String(a.name).localeCompare(String(b.name), "zh-CN"));
}

function countOf(kind) {
  if (!view.data) return 0;
  const items = view.data.items;
  if (kind === "favorite") return items.filter((item) => item.favorite).length;
  if (kind === "todo") return items.filter((item) => !item.organizedAt).length;
  if (kind === "issues") return items.filter((item) => item.status !== "ok").length;
  return items.length;
}

function renderFilters() {
  const root = $("filterChips");
  root.replaceChildren();
  for (const filter of FILTERS) {
    const chip = node("button", `chip${view.filter === filter.id ? " is-active" : ""}`, filter.label);
    chip.type = "button";
    chip.dataset.filter = filter.id;
    chip.append(node("b", null, String(countOf(filter.id))));
    chip.addEventListener("click", () => {
      view.filter = filter.id;
      view.limit = PAGE_SIZE;
      render();
    });
    root.append(chip);
  }
}

function renderCategories() {
  const root = $("categoryChips");
  root.replaceChildren();
  if (!view.data) return;
  const counts = new Map();
  for (const item of view.data.items) {
    counts.set(item.category, (counts.get(item.category) || 0) + 1);
  }
  const add = (value, label, count) => {
    const chip = node("button", `category-badge${view.category === value ? " is-active" : ""}`, label);
    chip.type = "button";
    if (count !== undefined) chip.append(node("b", null, String(count)));
    chip.addEventListener("click", () => {
      view.category = value;
      view.limit = PAGE_SIZE;
      render();
    });
    root.append(chip);
  };
  add("", "全部分类");
  for (const category of categoryList()) {
    const count = counts.get(category) || 0;
    if (count) add(category, category, count);
  }
}

function categoryList() {
  return view.data?.categories || view.data?.stats?.categories || [];
}

function applyCategoryState(categories, customCategories, hiddenCategories) {
  if (!view.data) return;
  if (Array.isArray(categories)) view.data.categories = categories;
  if (Array.isArray(customCategories)) view.data.customCategories = customCategories;
  if (Array.isArray(hiddenCategories)) view.data.hiddenCategories = hiddenCategories;
  if (view.data.stats) view.data.stats.categories = categoryList();
  render();
  renderCategoryManager();
}

function renderCategoryManager() {
  const root = $("categoryManagerList");
  if (!root || !view.data) return;
  root.replaceChildren();
  const custom = new Set(view.data.customCategories || []);
  const categories = categoryList();
  const hiddenCategories = Array.isArray(view.data.hiddenCategories) ? view.data.hiddenCategories : [];
  if (!categories.length) {
    root.append(node("p", "settings-note", "分类还没加载完。"));
    return;
  }
  let dragging = "";
  for (const category of categories) {
    const row = node("div", "category-manager-row");
    row.draggable = true;
    row.dataset.category = category;
    const handle = node("span", "category-drag", "⋮⋮");
    handle.title = "拖动调整顺序";
    const name = node("span", "category-name", category);
    const kind = node("span", "category-kind", custom.has(category) ? "自定义" : "内置");
    const actions = node("div", "category-row-actions");
    if (custom.has(category)) {
      const edit = node("button", null, "✎");
      edit.type = "button";
      edit.title = "重命名分类";
      edit.addEventListener("click", () => {
        const input = document.createElement("input");
        input.className = "category-rename-input";
        input.value = category;
        input.maxLength = 24;
        name.replaceWith(input);
        input.focus();
        input.select();
        const commit = async () => {
          const value = input.value.trim();
          if (!value || value === category) {
            renderCategoryManager();
            return;
          }
          try {
            const result = await kit.post("/category-rename", { from: category, to: value });
            for (const item of result.items || []) replaceItem(item);
            const nextCustom = (view.data.customCategories || []).map((entry) => entry === category ? value : entry)
              .filter((entry, index, list) => list.indexOf(entry) === index);
            applyCategoryState(result.categories, nextCustom);
            kit.notify(`分类已改为「${value}」`);
          } catch (error) {
            kit.notify(String(error?.message || error), "", 5200);
            renderCategoryManager();
          }
        };
        input.addEventListener("keydown", (event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          } else if (event.key === "Escape") {
            renderCategoryManager();
          }
        });
        input.addEventListener("blur", commit, { once: true });
      });
      actions.append(edit);
    }
    if (category !== "其他") {
      const dissolve = node("button", "category-dissolve", "解散");
      dissolve.type = "button";
      dissolve.title = custom.has(category) ? "删除这个自定义分类" : "隐藏这个内置分类，配方移入其他";
      dissolve.addEventListener("click", async () => {
        const builtin = !custom.has(category);
        const ok = await askConfirm({
          title: `解散分类「${category}」`,
          body: builtin
            ? "内置分类会从筛选条隐藏，其中的配方移动到「其他」。之后可以在下方「已解散」里恢复。"
            : "分类会被删除，其中的配方移动到「其他」。这个操作不会改动配方源文件。",
          confirmText: "解散",
        });
        if (!ok) return;
        setBusy(dissolve, true);
        try {
          const result = await kit.post("/category-delete", { name: category });
          for (const item of result.items || []) replaceItem(item);
          applyCategoryState(result.categories, result.customCategories, result.hiddenCategories);
          kit.notify(`已解散分类「${category}」，配方已移入「其他」`);
        } catch (error) {
          kit.notify(String(error?.message || error), "", 5200);
          setBusy(dissolve, false);
        }
      });
      actions.append(dissolve);
    }
    row.append(handle, name, kind, actions);
    row.addEventListener("dragstart", (event) => {
      dragging = category;
      row.classList.add("is-dragging");
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", category);
    });
    row.addEventListener("dragend", () => {
      dragging = "";
      for (const entry of root.querySelectorAll(".category-manager-row")) {
        entry.classList.remove("is-dragging", "is-drop-target");
      }
    });
    row.addEventListener("dragover", (event) => {
      if (!dragging || dragging === category) return;
      event.preventDefault();
      row.classList.add("is-drop-target");
    });
    row.addEventListener("dragleave", () => row.classList.remove("is-drop-target"));
    row.addEventListener("drop", async (event) => {
      event.preventDefault();
      const source = dragging;
      row.classList.remove("is-drop-target");
      if (!source || source === category) return;
      const rect = row.getBoundingClientRect();
      const after = event.clientY > rect.top + rect.height / 2;
      const order = categoryList().filter((entry) => entry !== source);
      let index = order.indexOf(category);
      if (index < 0) return;
      order.splice(index + (after ? 1 : 0), 0, source);
      view.data.categories = order;
      if (view.data.stats) view.data.stats.categories = order;
      renderCategoryManager();
      try {
        const result = await kit.post("/category-order", { categories: order });
        applyCategoryState(result.categories);
        kit.notify("分类顺序已保存", "", 2400);
      } catch (error) {
        kit.notify(String(error?.message || error), "", 5200);
        renderCategoryManager();
      }
    });
    root.append(row);
  }
  if (hiddenCategories.length) {
    root.append(node("div", "category-manager-subhead", "已解散"));
    for (const category of hiddenCategories) {
      const row = node("div", "category-manager-row is-dissolved");
      const spacer = node("span", "category-drag", "");
      const name = node("span", "category-name", category);
      const kind = node("span", "category-kind", "内置");
      const actions = node("div", "category-row-actions");
      const restore = node("button", "category-restore", "恢复");
      restore.type = "button";
      restore.title = "恢复到分类列表";
      restore.addEventListener("click", async () => {
        setBusy(restore, true);
        try {
          const result = await kit.post("/category-restore", { name: category });
          applyCategoryState(result.categories, result.customCategories, result.hiddenCategories);
          kit.notify(`已恢复分类「${category}」`);
        } catch (error) {
          kit.notify(String(error?.message || error), "", 5200);
          setBusy(restore, false);
        }
      });
      actions.append(restore);
      row.append(spacer, name, kind, actions);
      root.append(row);
    }
  }
}

function renderPackages() {
  const select = $("packageFilter");
  const current = view.packageId;
  select.replaceChildren();
  const all = node("option", null, "全部配方包");
  all.value = "";
  select.append(all);
  for (const pkg of view.data?.packages || []) {
    const option = node("option", null, `${pkg.name} (${pkg.templateCount})`);
    option.value = pkg.id;
    select.append(option);
  }
  select.value = current;
  refreshCustomSelect(select);
}

function updateSelectionBar() {
  const bar = $("selectionBar");
  const count = view.selected.size;
  updateSelectAllButton();
  if (!count) {
    bar.hidden = true;
    syncInteractiveRegions();
    return;
  }
  bar.hidden = false;
  $("selectionText").textContent = `已选 ${count} 个`;
  syncInteractiveRegions();
}

function updateSelectAllButton() {
  const button = $("selectAllBtn");
  if (!button) return;
  const items = filteredItems();
  const all = items.length > 0 && items.every((item) => view.selected.has(item.id));
  button.hidden = items.length === 0;
  button.classList.toggle("is-all", all);
  button.textContent = all ? "取消全选" : `全选 ${items.length}`;
}

function selectCard(id, selected) {
  if (selected) view.selected.add(id);
  else view.selected.delete(id);
  persistSelection();
  const card = document.querySelector(`[data-recipe-id="${CSS.escape(id)}"]`);
  if (card) {
    card.classList.toggle("is-selected", selected);
    const checkbox = card.querySelector(".card-select input");
    if (checkbox) checkbox.checked = selected;
  }
  updateSelectionBar();
}

async function persistSelection() {
  try {
    await hana.state.set("selection", [...view.selected]);
  } catch {
    // Selection is still usable for this card instance.
  }
}

async function restoreSelection() {
  try {
    const result = await hana.state.get("selection");
    if (Array.isArray(result?.value)) {
      view.selected = new Set(result.value.filter((id) => typeof id === "string"));
    }
  } catch {
    // Older hosts may not expose card-instance state.
  }
}

function previewKey(item, thumb = false) {
  return `${item.id}|${item.sourceHash}|${item.repairPreview ? 1 : 0}|${thumb ? 1 : 0}`;
}

async function fetchPreview(item, { thumb = false } = {}) {
  const key = previewKey(item, thumb);
  if (view.previews.has(key)) return view.previews.get(key);
  if (view.previewRequests.has(key)) return view.previewRequests.get(key);
  const query = new URLSearchParams({
    id: item.id,
    repair: item.repairPreview ? "1" : "0",
  });
  if (thumb) query.set("thumb", "1");
  const request = (async () => {
    const result = await kit.get(`/preview?${query.toString()}`);
    const value = {
      html: result.html,
      issues: result.issues || [],
      repaired: result.repaired,
      health: result.health || null,
    };
    if (view.previews.size >= 48) {
      const oldest = view.previews.keys().next().value;
      if (oldest) view.previews.delete(oldest);
    }
    view.previews.set(key, value);
    return value;
  })();
  view.previewRequests.set(key, request);
  try {
    return await request;
  } finally {
    if (view.previewRequests.get(key) === request) view.previewRequests.delete(key);
  }
}

async function loadThumbPreview(card, target) {
  const { item, iframe, fallback } = target;
  try {
    const preview = await fetchPreview(item, { thumb: true });
    if (pendingPreviews.get(card)?.item !== item) return;
    iframe.srcdoc = preview.html;
    iframe.dataset.previewHealth = preview.health?.status || "";
    iframe.hidden = false;
    fallback.hidden = true;
  } catch (error) {
    fallback.hidden = false;
    fallback.textContent = "预览不可用";
    fallback.title = String(error?.message || error);
  }
}

function issueLabel(item) {
  if (!item.issues?.length) return "";
  return `${item.issues.length} 处提示`;
}

function createPreviewBox(item) {
  const box = node("div", "preview-box");
  const fallback = node("div", "preview-fallback");
  freefallback(fallback, item);
  const stage = node("div", "preview-stage");
  const pageWidth = Math.max(240, Math.min(1440, Number(item.preferredWidthPx) || THUMB_FALLBACK_WIDTH));
  box.dataset.pageWidth = String(pageWidth);
  box.style.setProperty("--rs-thumb-page-width", `${pageWidth}px`);
  const iframe = document.createElement("iframe");
  iframe.title = `${item.name} 预览`;
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.setAttribute("loading", "lazy");
  iframe.setAttribute("tabindex", "-1");
  iframe.hidden = true;
  iframe.style.width = `${pageWidth}px`;
  iframe.style.height = `${THUMB_STAGE_HEIGHT}px`;
  stage.append(iframe);
  box.append(fallback, stage);
  box.style.setProperty("--rs-thumb-scale", "0.2");
  thumbScaleObserver?.observe(box);
  return { box, iframe, fallback };
}

function freefallback(fallback, item) {
  fallback.textContent = item.templatePath ? "载入预览…" : "REFERENCE";
  fallback.dataset.kind = item.kind || "template";
}

function badgeLine(item) {
  const badges = node("div", "badge-line");
  badges.append(node("span", "mini-badge cat", item.category || "其他"));
  if (item.favorite) badges.append(node("span", "mini-badge fav", "★ 偏好"));
  if (item.status !== "ok") badges.append(node("span", "mini-badge warn", issueLabel(item)));
  if (!item.organizedAt) badges.append(node("span", "mini-badge", "待整理"));
  return badges;
}

function updateRecipeCard(card, item) {
  const parts = cardParts.get(card);
  if (!parts) return;
  card.dataset.recipeId = item.id;
  card.classList.toggle("is-selected", view.selected.has(item.id));
  parts.checkbox.checked = view.selected.has(item.id);
  parts.star.classList.toggle("is-on", Boolean(item.favorite));
  parts.star.title = item.favorite ? "取消收藏" : "收藏,生成卡片时优先使用";
  parts.star.setAttribute("aria-pressed", item.favorite ? "true" : "false");
  parts.title.textContent = item.name;
  parts.kind.textContent = item.kind === "reference" ? "参考" : item.kind === "example" ? "示例" : "模板";
  parts.description.textContent = item.description || "还没有整理说明,点开详情补一句它适合做什么。";
  const badges = badgeLine(item);
  parts.badges.replaceWith(badges);
  parts.badges = badges;

  const pageWidth = Math.max(240, Math.min(1440, Number(item.preferredWidthPx) || THUMB_FALLBACK_WIDTH));
  if (Number(parts.box.dataset.pageWidth) !== pageWidth) {
    parts.box.dataset.pageWidth = String(pageWidth);
    parts.box.style.setProperty("--rs-thumb-page-width", `${pageWidth}px`);
    parts.iframe.style.width = `${pageWidth}px`;
  }
  parts.iframe.title = `${item.name} 预览`;

  const key = previewKey(item, true);
  if (parts.previewKey === key) return;
  parts.previewKey = key;
  parts.iframe.srcdoc = "";
  parts.iframe.hidden = true;
  delete parts.iframe.dataset.previewHealth;
  freefallback(parts.fallback, item);
  pendingPreviews.set(card, { item, iframe: parts.iframe, fallback: parts.fallback });
  previewObserver.observe(card);
}

function disposeRecipeCard(card) {
  previewObserver.unobserve(card);
  thumbScaleObserver?.unobserve(card);
  pendingPreviews.delete(card);
  card.remove();
}

function recipeCard(item) {
  const card = node("article", "recipe-card");
  card.dataset.recipeId = item.id;
  const itemId = item.id;

  const { box, iframe, fallback } = createPreviewBox(item);
  const selectLabel = node("label", "card-select");
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = view.selected.has(item.id);
  checkbox.title = "选择配方";
  checkbox.addEventListener("change", () => selectCard(itemId, checkbox.checked));
  selectLabel.append(checkbox);

  const star = node("button", `card-star${item.favorite ? " is-on" : ""}`, "★");
  star.type = "button";
  star.title = item.favorite ? "取消收藏" : "收藏,生成卡片时优先使用";
  star.setAttribute("aria-pressed", item.favorite ? "true" : "false");
  star.addEventListener("click", (event) => {
    event.stopPropagation();
    const current = recipeById(itemId);
    if (current) toggleFavorite(current);
  });

  box.append(selectLabel, star);
  box.addEventListener("click", (event) => {
    if (event.target.closest(".card-select") || event.target.closest(".card-star")) return;
    openDetail(itemId);
  });

  const body = node("div", "recipe-body");
  const titleRow = node("div", "recipe-title-row");
  const title = node("span", "recipe-title", item.name);
  const kind = node("span", "kind-mark", item.kind === "reference" ? "参考" : item.kind === "example" ? "示例" : "模板");
  titleRow.append(title, kind);
  body.append(titleRow);

  const description = node("div", "recipe-desc", item.description || "还没有整理说明,点开详情补一句它适合做什么。");
  body.append(description);

  const badges = badgeLine(item);
  body.append(badges);

  const foot = node("div", "recipe-foot");
  const detailBtn = node("button", "foot-action primary", "详情");
  detailBtn.type = "button";
  detailBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    openDetail(itemId);
  });
  const refBtn = node("button", "foot-action", "引用");
  refBtn.type = "button";
  refBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    copyReference([itemId]);
  });
  foot.append(detailBtn, refBtn, node("span", "foot-spacer"));
  body.append(foot);
  card.append(box, body);
  cardParts.set(card, {
    box,
    iframe,
    fallback,
    checkbox,
    star,
    title,
    kind,
    description,
    badges,
    previewKey: previewKey(item, true),
  });
  pendingPreviews.set(card, { item, iframe, fallback });
  previewObserver.observe(card);
  card.classList.toggle("is-selected", view.selected.has(item.id));
  return card;
}

function renderGallery(items) {
  const gallery = $("gallery");
  const wanted = new Set(items.map((item) => item.id));
  for (const [id, card] of view.cards) {
    if (wanted.has(id)) continue;
    view.cards.delete(id);
    disposeRecipeCard(card);
  }
  const fresh = [];
  items.forEach((item, index) => {
    let card = view.cards.get(item.id);
    if (!card) {
      card = recipeCard(item);
      view.cards.set(item.id, card);
      fresh.push(card);
    }
    card.style.order = String(index);
    updateRecipeCard(card, item);
  });
  if (fresh.length) gallery.append(...fresh);
}

function render() {
  if (!view.data) return;
  summarize();
  renderFilters();
  renderCategories();
  renderPackages();
  updateSelectionBar();

  const items = filteredItems();
  $("visibleCount").textContent = `显示 ${Math.min(items.length, view.limit)} / ${items.length}`;
  $("loadingState").hidden = true;
  $("gallery").hidden = items.length === 0;
  renderGallery(items.slice(0, view.limit));
  $("emptyState").hidden = items.length !== 0;
  const empty = $("emptyState");
  if (!items.length) {
    empty.querySelector("strong").textContent = view.data.items.length ? "没有匹配的配方" : "还没有可选配方";
    empty.querySelector("span").textContent = view.data.items.length
      ? "换个关键词、分类或配方包试试。"
      : "确认 Hana 配方目录里已有配方包,然后点右上角刷新。";
  }
  $("moreRow").hidden = items.length <= view.limit;
  if (items.length > view.limit) {
    $("moreBtn").textContent = `再显示 ${Math.min(PAGE_SIZE, items.length - view.limit)} 个(还有 ${items.length - view.limit} 个)`;
  }
  if (view.detailId) refreshDetail();
}

function replaceItem(item) {
  if (!view.data || !item) return;
  const index = view.data.items.findIndex((entry) => entry.id === item.id);
  if (index >= 0) view.data.items[index] = item;
}

async function writeClipboard(text) {
  const value = String(text ?? "");
  if (!value) return false;
  try {
    const result = await hana.clipboard.writeText({ text: value });
    if (result?.written) return true;
  } catch {
    // Fall through to the browser clipboard.
  }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fall through to a temporary textarea.
  }
  try {
    const area = document.createElement("textarea");
    area.value = value;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

async function copyReference(ids) {
  const list = Array.from(new Set(ids.filter(Boolean)));
  if (!list.length) return;
  try {
    const result = await kit.post("/reference", { ids: list, intent: "网页、卡片或前端设计参考" });
    const ok = await writeClipboard(result.markdown);
    if (ok) kit.notify(`已复制 ${result.count} 个配方引用,可直接粘贴到对话`);
    else kit.notify("引用已生成,但系统剪贴板没有写入成功", "", 5200);
  } catch (error) {
    kit.notify(String(error?.message || error), "", 5200);
  }
}

async function toggleFavorite(item) {
  const next = !item.favorite;
  try {
    const result = await kit.post("/favorite", {
      id: item.id,
      favorite: next,
      note: item.favoriteNote || "",
    });
    replaceItem(result.item);
    view.detailFillPending = true;
    render();
    kit.notify(next ? "已收藏;生成卡片时会优先使用这个配方" : "已取消收藏");
  } catch (error) {
    kit.notify(String(error?.message || error), "", 5200);
  }
}

let organizing = false;

function chunkList(list, size) {
  const chunks = [];
  for (let index = 0; index < list.length; index += size) chunks.push(list.slice(index, index + size));
  return chunks;
}

function setOrganizeProgress(done, total, visible = true) {
  const wrap = $("organizeProgress");
  const fill = $("organizeProgressFill");
  if (!wrap || !fill) return;
  if (!visible || total <= 0) {
    wrap.hidden = true;
    fill.style.width = "0%";
    return;
  }
  wrap.hidden = false;
  const percent = Math.max(0, Math.min(100, Math.round((done / total) * 100)));
  fill.style.width = `${percent}%`;
  wrap.setAttribute("aria-valuenow", String(percent));
}

async function organizeItems(ids, mode = "auto") {
  const list = Array.from(new Set(ids.filter(Boolean)));
  if (!list.length) {
    kit.notify("先选择配方,或让当前列表里有可整理项", "", 4400);
    return;
  }
  if (organizing) {
    kit.notify("正在整理,请稍候", "", 2400);
    return;
  }
  organizing = true;
  const button = $("organizeBtn");
  setBusy(button, true);
  const warnings = [];
  let aiCount = 0;
  try {
    setOrganizeProgress(0, list.length);
    if (mode === "auto") {
      const quick = await kit.post("/organize", { ids: list, mode: "local" });
      for (const item of quick.updated || []) replaceItem(item);
      view.detailFillPending = true;
      render();
      setStatus("busy", `已按本地规则整理 ${list.length} 个,正在补中文说明…`);
      kit.notify(`已先整理 ${quick.updated?.length || 0} 个,正在补中文说明…`, "", 3000);
    }
    const chunks = chunkList(list, 8);
    let cursor = 0;
    let done = 0;
    setStatus("busy", `整理中 0/${list.length}…`);
    const worker = async () => {
      while (cursor < chunks.length) {
        const batch = chunks[cursor];
        cursor += 1;
        const result = await kit.post("/organize", { ids: batch, mode });
        for (const item of result.updated || []) replaceItem(item);
        view.detailFillPending = true;
        done += batch.length;
        aiCount += Number(result.aiCount) || 0;
        for (const warning of result.warnings || []) {
          if (!warnings.includes(warning)) warnings.push(warning);
        }
        setOrganizeProgress(done, list.length);
        setStatus("busy", `整理中 ${done}/${list.length}…`);
        render();
        setStatus("busy", `整理中 ${done}/${list.length}…`);
      }
    };
    await Promise.all([worker(), worker()]);
    setOrganizeProgress(list.length, list.length);
    setStatus("busy", `已整理 ${list.length} 个配方`);
    if (warnings.length) kit.notify(warnings[0], "", 6000);
    else if (aiCount) kit.notify(`已用模型整理 ${aiCount} 个配方`);
    else kit.notify(`已整理 ${list.length} 个配方`);
    window.setTimeout(() => {
      if (!organizing) setOrganizeProgress(0, 0, false);
    }, 900);
  } catch (error) {
    setOrganizeProgress(0, 0, false);
    kit.notify(String(error?.message || error), "", 5600);
  } finally {
    organizing = false;
    setBusy(button, false);
    summarize();
  }
}

async function repairItems(ids) {
  const list = Array.from(new Set(ids.filter(Boolean)));
  if (!list.length) return;
  try {
    const result = await kit.post("/repair", { ids: list, enabled: true });
    for (const item of result.items || []) replaceItem(item);
    view.detailFillPending = true;
    render();
    kit.notify(`已修复 ${list.length} 个配方的预览`);
  } catch (error) {
    kit.notify(String(error?.message || error), "", 5200);
  }
}

async function saveItem(item, patch) {
  const result = await kit.post("/item", { id: item.id, ...patch });
  replaceItem(result.item);
  return result.item;
}

function showDetailLayer(show) {
  $("detailLayer").hidden = !show;
  if (show) {
    document.body.classList.add("detail-open");
    document.body.dataset.detailMode = ui.detailMode;
  } else {
    document.body.classList.remove("detail-open");
    delete document.body.dataset.detailMode;
  }
}

function openDetail(id) {
  view.detailId = id;
  view.detailFillPending = true;
  view.detailPreviewKey = "";
  showDetailLayer(true);
  $("detailLayer").querySelector(".detail-scroll").scrollTop = 0;
  refreshDetail(true);
}

function closeDetail() {
  view.detailId = "";
  view.detailFillPending = false;
  view.detailPreviewKey = "";
  detailPreviewSeq += 1;
  $("detailPreview").srcdoc = "";
  showDetailLayer(false);
  $("bigPreview").hidden = true;
}

function setDetailIssues(item, previewIssues) {
  const box = $("detailIssues");
  const issues = [
    ...(Array.isArray(item.issues) ? item.issues : []),
    ...(Array.isArray(previewIssues) ? previewIssues : []),
  ];
  const unique = [];
  const seen = new Set();
  for (const issue of issues) {
    const message = String(issue?.message || issue || "").trim();
    if (!message || seen.has(message)) continue;
    seen.add(message);
    unique.push(issue);
  }
  box.replaceChildren();
  box.hidden = unique.length === 0;
  for (const issue of unique) {
    box.append(node("div", null, String(issue.message || issue)));
    if (issue.values?.length) box.append(node("span", null, issue.values.join(" · ")));
  }
}

function waitForFrameLoad(frame, timeout = 6000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      frame.removeEventListener("load", onLoad);
      resolve(ok);
    };
    const onLoad = () => finish(true);
    frame.addEventListener("load", onLoad, { once: true });
    window.setTimeout(() => finish(false), timeout);
  });
}

function nextPaint() {
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => window.requestAnimationFrame(resolve));
  });
}

async function loadDetailPreview(item, force = false) {
  const frame = $("detailPreview");
  const state = $("detailPreviewState");
  const key = previewKey(item, false);
  if (!force && view.detailPreviewKey === key) return;
  view.detailPreviewKey = key;
  const seq = detailPreviewSeq + 1;
  detailPreviewSeq = seq;
  state.hidden = false;
  state.textContent = "预览加载中...";
  frame.hidden = false;
  try {
    const preview = await fetchPreview(item);
    if (seq !== detailPreviewSeq) return;
    const startedAt = Date.now();
    const loaded = waitForFrameLoad(frame);
    frame.srcdoc = preview.html;
    frame.dataset.previewHealth = preview.health?.status || "";
    const finished = await loaded;
    if (seq !== detailPreviewSeq) return;
    if (!finished) {
      state.textContent = "详情预览还没加载完，可点「放大预览」重试。";
      return;
    }
    const remain = 120 - (Date.now() - startedAt);
    if (remain > 0) await new Promise((resolve) => window.setTimeout(resolve, remain));
    await nextPaint();
    if (seq !== detailPreviewSeq) return;
    state.hidden = true;
    if (force) setDetailIssues(item, preview.issues);
  } catch (error) {
    if (seq !== detailPreviewSeq) return;
    view.detailPreviewKey = "";
    state.textContent = `预览加载失败:${String(error?.message || error).slice(0, 120)}`;
  }
}

function refreshDetail(forcePreview = false) {
  const item = currentItem();
  if (!item) {
    if (view.detailId) closeDetail();
    return;
  }
  $("detailTitle").textContent = item.name;
  $("detailPackage").textContent = `${item.packageName || item.packageId} · ${item.templatePath || "参考配方"}`;
  $("detailFavBtn").classList.toggle("is-on", Boolean(item.favorite));
  $("detailFavBtn").setAttribute("aria-pressed", item.favorite ? "true" : "false");
  $("detailRepairBtn").textContent = item.repairPreview ? "使用原始预览" : "修复预览";
  $("detailTemplate").textContent = item.templatePath || "无卡片模板";
  $("detailFields").textContent = (item.requiredFields?.length ? item.requiredFields : item.fields)?.join("、") || "无状态字段";
  setDetailIssues(item, []);

  if (view.detailFillPending) {
    view.detailFillPending = false;
    $("editName").value = item.name || "";
    $("editDescription").value = item.description || "";
    $("editTags").value = (item.tags || []).join(", ");
    $("editFavNote").value = item.favoriteNote || "";
    const select = $("editCategory");
    select.replaceChildren();
    for (const category of categoryList()) {
      const option = node("option", null, category);
      option.value = category;
      select.append(option);
    }
    select.value = item.category || "其他";
    refreshCustomSelect(select);
    $("detailSaveHint").textContent = item.organizedAt
      ? `上次整理:${new Date(item.organizedAt).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}`
      : "还没有整理过";
  }
  loadDetailPreview(item, forcePreview);
}

async function openBigPreview() {
  const item = currentItem();
  if (!item) return;
  try {
    const preview = await fetchPreview(item);
    $("bigPreviewFrame").srcdoc = preview.html;
    $("bigPreviewFrame").dataset.previewHealth = preview.health?.status || "";
    $("bigPreview").hidden = false;
  } catch (error) {
    kit.notify(String(error?.message || error), "", 5200);
  }
}

async function favoriteSelected() {
  const ids = [...view.selected];
  if (!ids.length) return;
  try {
    const results = await Promise.all(ids.map((id) => kit.post("/favorite", { id, favorite: true })));
    for (const result of results) replaceItem(result.item);
    view.detailFillPending = true;
    render();
    kit.notify(`已收藏 ${ids.length} 个配方`);
  } catch (error) {
    kit.notify(String(error?.message || error), "", 5200);
  }
}

async function moveSelectedToCategory(category) {
  const ids = [...view.selected];
  if (!ids.length) return;
  const name = await ensureCategory(category);
  try {
    const result = await kit.post("/bulk-category", { ids, category: name });
    for (const item of result.items || []) replaceItem(item);
    if (Array.isArray(result.categories)) {
      view.data.categories = result.categories;
      if (view.data.stats) view.data.stats.categories = result.categories;
    }
    view.detailFillPending = true;
    render();
    kit.notify(`已把 ${ids.length} 个配方移到「${name}」`, "", 3200);
  } catch (error) {
    kit.notify(String(error?.message || error), "", 5200);
  }
}

async function load(force = false) {
  if (view.loading) return;
  view.loading = true;
  setStatus("busy", "正在读取配方库...");
  $("banner").hidden = true;
  $("loadingState").hidden = false;
  $("gallery").hidden = true;
  $("emptyState").hidden = true;
  setBusy($("refreshBtn"), true);
  if (force) setBusy($("organizeBtn"), true);
  try {
    if (force) await kit.post("/rescan", {});
    const data = await kit.get("/state");
    view.data = data;
    view.selected = new Set([...view.selected].filter((id) => data.items.some((item) => item.id === id)));
    await persistSelection();
    view.limit = PAGE_SIZE;
    render();
  } catch (error) {
    setStatus("bad", "配方库读取失败");
    $("loadingState").hidden = true;
    $("emptyState").hidden = false;
    $("emptyState").querySelector("strong").textContent = "配方库读取失败";
    $("emptyState").querySelector("span").textContent = String(error?.message || error);
    kit.notify(String(error?.message || error), "", 6000);
  } finally {
    view.loading = false;
    setBusy($("refreshBtn"), false);
    if (force) setBusy($("organizeBtn"), false);
  }
}

function debounce(fn, timeout = 140) {
  let timer = 0;
  return (...args) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => fn(...args), timeout);
  };
}

function bindEvents() {
  enhanceSelect($("packageFilter"));
  enhanceSelect($("detailMode"));
  enhanceSelect($("editCategory"), {
    createLabel: "＋ 新建分类",
    onCreate: ensureCategory,
  });
  $("confirmOk").addEventListener("click", () => closeConfirm(true));
  $("confirmCancel").addEventListener("click", () => closeConfirm(false));
  $("confirmCloseBtn").addEventListener("click", () => closeConfirm(false));
  $("confirmLayer").addEventListener("click", (event) => {
    if (event.target === $("confirmLayer")) closeConfirm(false);
  });
  document.addEventListener("pointerdown", (event) => {
    if (!activeSelectMenu) return;
    if (activeSelectMenu.contains(event.target) || activeSelectAnchor?.contains(event.target)) return;
    closeSelectMenu();
  });
  window.addEventListener("resize", closeSelectMenu);
  document.addEventListener("scroll", (event) => {
    if (!activeSelectMenu) return;
    const target = event.target;
    if (target instanceof Node && (activeSelectMenu.contains(target) || activeSelectAnchor?.contains(target))) return;
    closeSelectMenu();
  }, true);
  $("refreshBtn").addEventListener("click", () => load(true));
  $("settingsBtn").addEventListener("click", () => {
    const panel = $("settingsPopover");
    $("categoryPopover").hidden = true;
    panel.hidden = !panel.hidden;
    if (!panel.hidden) syncInteractiveRegions();
  });
  $("settingsCloseBtn").addEventListener("click", () => {
    $("settingsPopover").hidden = true;
    syncInteractiveRegions();
  });
  $("categoryManageBtn").addEventListener("click", () => {
    const popover = $("categoryPopover");
    $("settingsPopover").hidden = true;
    popover.hidden = !popover.hidden;
    if (!popover.hidden) renderCategoryManager();
  });
  $("categoryCloseBtn").addEventListener("click", () => {
    $("categoryPopover").hidden = true;
  });
  $("categoryAddForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = $("categoryAddInput");
    const button = event.submitter || $("categoryAddForm").querySelector("button[type=submit]");
    const value = input.value.trim();
    if (!value) return;
    setBusy(button, true);
    try {
      await ensureCategory(value);
      applyCategoryState(categoryList(), view.data.customCategories);
      input.value = "";
      kit.notify(`已添加分类「${value}」`);
    } catch (error) {
      kit.notify(String(error?.message || error), "", 5200);
    } finally {
      setBusy(button, false);
    }
  });
  $("detailMode").addEventListener("change", (event) => {
    ui.detailMode = event.target.value;
    saveUiSettings();
    toggleFloatRows();
    updateSettingsPreview();
    if (! $("detailLayer").hidden) document.body.dataset.detailMode = ui.detailMode;
    kit.notify(ui.detailMode === "float" ? "详情将以浮窗打开" : "详情将钉在右侧", "", 2600);
  });
  $("floatWidth").addEventListener("input", (event) => {
    ui.floatWidth = Number(event.target.value);
    applyUiSettings();
    saveUiSettings();
  });
  $("floatHeight").addEventListener("input", (event) => {
    ui.floatHeight = Number(event.target.value);
    applyUiSettings();
    saveUiSettings();
  });
  $("skillBtn").addEventListener("click", async () => {
    const prompt = [
      "请使用配方工坊内置的「万物转配方」技能，把下面的素材做成一个 Hana 配方：",
      "",
      "- 素材：〈在这里附上图片、网页链接、截图或文字〉",
      "- 用途：〈卡片 / 网页 / 前端 / 其他〉",
      "",
      "要求：先提炼配色、字体、版式、组件和交互，再新建配方包并自检预览，最后告诉我配方 id 和打开方式。",
    ].join("\n");
    const ok = await writeClipboard(prompt);
    kit.notify(ok ? "已复制「万物转配方」指令,粘贴给 Agent 并附上素材即可" : "复制失败,请手动打开技能", "", 4800);
  });
  const wheelToHorizontal = (element) => {
    element.addEventListener("wheel", (event) => {
      if (element.scrollWidth <= element.clientWidth + 1) return;
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      event.preventDefault();
      element.scrollLeft += event.deltaY;
    }, { passive: false });
  };
  wheelToHorizontal($("categoryChips"));
  wheelToHorizontal($("filterChips"));
  $("searchInput").addEventListener("input", debounce((event) => {
    view.query = event.target.value || "";
    view.limit = PAGE_SIZE;
    render();
  }));
  $("packageFilter").addEventListener("change", (event) => {
    view.packageId = event.target.value || "";
    view.limit = PAGE_SIZE;
    render();
  });
  $("organizeBtn").addEventListener("click", () => {
    const ids = view.selected.size
      ? [...view.selected]
      : filteredItems().slice(0, view.limit).map((item) => item.id);
    organizeItems(ids, "auto");
  });
  $("selectFavoriteBtn").addEventListener("click", favoriteSelected);
  $("selectMoveBtn").addEventListener("click", () => {
    if (!view.selected.size) return;
    openChoiceMenu($("selectMoveBtn"), categoryList(), currentItem()?.category || "", moveSelectedToCategory, {
      label: "＋ 新建分类",
    });
  });
  $("selectRepairBtn").addEventListener("click", () => repairItems([...view.selected]));
  $("copyRefsBtn").addEventListener("click", () => copyReference([...view.selected]));
  $("clearSelectionBtn").addEventListener("click", () => {
    view.selected.clear();
    persistSelection();
    render();
  });
  $("selectAllBtn").addEventListener("click", () => {
    const items = filteredItems();
    if (!items.length) return;
    const all = items.every((item) => view.selected.has(item.id));
    if (all) items.forEach((item) => view.selected.delete(item.id));
    else items.forEach((item) => view.selected.add(item.id));
    persistSelection();
    render();
    kit.notify(all ? "已取消当前列表的全选" : `已全选 ${items.length} 个配方`, "", 2600);
  });
  $("moreBtn").addEventListener("click", () => {
    view.limit += PAGE_SIZE;
    render();
  });
  $("detailBackBtn").addEventListener("click", closeDetail);
  $("detailLayer").addEventListener("click", (event) => {
    if (event.target === $("detailLayer")) closeDetail();
  });
  $("detailFavBtn").addEventListener("click", () => {
    const item = currentItem();
    if (item) toggleFavorite(item);
  });
  $("detailCopyBtn").addEventListener("click", () => {
    if (view.detailId) copyReference([view.detailId]);
  });
  $("detailOrganizeBtn").addEventListener("click", async () => {
    const item = currentItem();
    if (!item) return;
    await organizeItems([item.id], "auto");
    view.detailFillPending = true;
    refreshDetail();
  });
  $("detailRepairBtn").addEventListener("click", async () => {
    const item = currentItem();
    if (!item) return;
    const button = $("detailRepairBtn");
    setBusy(button, true);
    try {
      const updated = await saveItem(item, { repairPreview: !item.repairPreview });
      replaceItem(updated);
      render();
    } catch (error) {
      kit.notify(String(error?.message || error), "", 5200);
    } finally {
      setBusy(button, false);
    }
  });
  $("detailOpenBtn").addEventListener("click", openBigPreview);
  $("bigPreviewClose").addEventListener("click", () => {
    $("bigPreview").hidden = true;
    $("bigPreviewFrame").srcdoc = "";
  });
  $("detailForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const item = currentItem();
    if (!item) return;
    const button = $("detailSaveBtn");
    setBusy(button, true);
    try {
      const updated = await saveItem(item, {
        name: $("editName").value.trim(),
        description: $("editDescription").value.trim(),
        category: $("editCategory").value,
        tags: splitTags($("editTags").value),
        favoriteNote: $("editFavNote").value.trim(),
        favorite: item.favorite,
        repairPreview: item.repairPreview,
      });
      replaceItem(updated);
      view.detailFillPending = true;
      render();
      kit.notify("整理结果已保存");
    } catch (error) {
      $("detailSaveHint").textContent = String(error?.message || error);
    } finally {
      setBusy(button, false);
    }
  });
  window.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!$("confirmLayer").hidden) {
      closeConfirm(false);
      return;
    }
    if (activeSelectMenu && !activeSelectMenu.hidden) {
      closeSelectMenu();
      return;
    }
    if (!$("bigPreview").hidden) {
      $("bigPreview").hidden = true;
      $("bigPreviewFrame").srcdoc = "";
      return;
    }
    if (!$("detailLayer").hidden) closeDetail();
  });
}

async function boot() {
  detectHostChrome();
  bindEvents();
  applyUiSettings();
  try {
    await Promise.resolve(hana.ready());
  } catch {
    // Older hosts may not return a promise.
  }
  if (typeof ResizeObserver === "function") {
    const tools = document.querySelector(".head-tools");
    if (tools) new ResizeObserver(() => syncInteractiveRegions()).observe(tools);
  }
  window.addEventListener("resize", syncInteractiveRegions);
  syncInteractiveRegions();
  await restoreSelection();
  await load();
  syncInteractiveRegions();
}

boot();
