const ISSUE_DEFAULTS = {
  "render.template-missing": {
    group: "render",
    severity: "error",
    label: "模板缺失",
    autoFix: "none",
    confidence: "high",
  },
  "render.template-unreadable": {
    group: "render",
    severity: "error",
    label: "模板无法读取",
    autoFix: "none",
    confidence: "high",
  },
  "render.preview-fallback": {
    group: "fidelity",
    severity: "warn",
    label: "使用结构示意预览",
    autoFix: "schematic",
    confidence: "high",
  },
  "content.unresolved-placeholder": {
    group: "content",
    severity: "error",
    label: "未解析的占位符",
    autoFix: "sample",
    confidence: "high",
  },
  "content.invalid-card-state": {
    group: "content",
    severity: "error",
    label: "卡片状态 JSON 无效",
    autoFix: "none",
    confidence: "high",
  },
  "content.empty-card-state": {
    group: "content",
    severity: "warn",
    label: "卡片状态为空",
    autoFix: "sample",
    confidence: "high",
  },
  "content.empty-preview": {
    group: "content",
    severity: "error",
    label: "预览没有可见内容",
    autoFix: "runtime",
    confidence: "high",
  },
  "content.blank": {
    group: "content",
    severity: "error",
    label: "渲染后近乎空白",
    autoFix: "none",
    confidence: "high",
  },
  "asset.missing-image": {
    group: "asset",
    severity: "warn",
    label: "图片素材缺失",
    autoFix: "placeholder",
    confidence: "high",
  },
  "asset.missing-style": {
    group: "asset",
    severity: "error",
    label: "样式素材缺失",
    autoFix: "none",
    confidence: "high",
  },
  "asset.missing-script": {
    group: "asset",
    severity: "error",
    label: "脚本素材缺失",
    autoFix: "none",
    confidence: "high",
  },
  "asset.missing": {
    group: "asset",
    severity: "warn",
    label: "素材缺失",
    autoFix: "placeholder",
    confidence: "high",
  },
  "layout.horizontal-overflow": {
    group: "layout",
    severity: "warn",
    label: "横向溢出",
    autoFix: "fit",
    confidence: "high",
  },
  "layout.clipped-text": {
    group: "layout",
    severity: "warn",
    label: "文字被裁切",
    autoFix: "none",
    confidence: "medium",
  },
  "contrast.low": {
    group: "contrast",
    severity: "warn",
    label: "文字对比度不足",
    autoFix: "runtime-color",
    confidence: "high",
  },
  "contrast.unverified": {
    group: "contrast",
    severity: "info",
    label: "图片/视频背景下的对比度未判定",
    autoFix: "none",
    confidence: "low",
  },
  "readability.tiny-text": {
    group: "readability",
    severity: "info",
    label: "字号过小",
    autoFix: "none",
    confidence: "medium",
  },
  "runtime.script-error": {
    group: "runtime",
    severity: "warn",
    label: "预览脚本报错",
    autoFix: "none",
    confidence: "medium",
  },
  "performance.preview-too-large": {
    group: "performance",
    severity: "info",
    label: "预览体积过大",
    autoFix: "none",
    confidence: "high",
  },
  "reference.only": {
    group: "fidelity",
    severity: "info",
    label: "没有卡片模板，仅展示参考内容",
    autoFix: "none",
    confidence: "high",
  },
};

const SEVERITY_WEIGHT = { error: 3, warn: 2, info: 1 };

function issue(code, details = {}) {
  const defaults = ISSUE_DEFAULTS[code] || {
    group: "other",
    severity: "info",
    label: code,
    autoFix: "none",
    confidence: "low",
  };
  const resolved = details.resolved === true;
  return {
    code,
    group: defaults.group,
    severity: details.severity || defaults.severity,
    label: details.label || defaults.label,
    source: details.source || "static",
    autoFix: details.autoFix || defaults.autoFix,
    confidence: details.confidence || defaults.confidence,
    resolved,
    ...details,
  };
}

function stateText(html) {
  const match = String(html || "").match(/<script[^>]*data-card-state[^>]*>([\s\S]*?)<\/script>/i);
  if (!match) return { present: false, length: 0, emptyValues: 0, invalid: false };
  try {
    const value = JSON.parse(match[1]);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return { present: true, length: 0, emptyValues: 0, invalid: true };
    }
    let length = 0;
    let emptyValues = 0;
    for (const entry of Object.values(value)) {
      const text = typeof entry === "string" ? entry.trim() : entry == null ? "" : JSON.stringify(entry);
      length += text.length;
      if (!text || text === "[]" || text === "{}") emptyValues += 1;
    }
    return { present: true, length, emptyValues, invalid: false };
  } catch {
    return { present: true, length: 0, emptyValues: 0, invalid: true };
  }
}

function textLength(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim().length;
}

function visibleMarkup(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ");
}

function hasUnresolvedPlaceholder(html) {
  return /\{\{\s*[A-Za-z0-9_.-]+\s*\}\}/.test(visibleMarkup(html));
}

export function issueInfo(code) {
  return issue(code);
}

export function classifyPreview({
  source = "",
  previewHtml = "",
  previewIssues = [],
  repaired = false,
  schematic = false,
  templatePath = "",
  referenceOnly = false,
  htmlBytes = 0,
  runtimeIssues = [],
} = {}) {
  const issues = [];

  if (!templatePath && referenceOnly) {
    issues.push(issue("reference.only", { source: "static", evidence: "没有 templatePath" }));
  } else if (!templatePath) {
    issues.push(issue("render.template-missing", { source: "static", evidence: "没有 templatePath" }));
  }

  for (const entry of previewIssues || []) {
    const kind = String(entry?.kind || "");
    const message = String(entry?.message || "");
    if (kind === "missing-template") {
      issues.push(issue("render.template-unreadable", { source: "static", evidence: message }));
    } else if (kind === "missing-asset") {
      if (/样式/.test(message)) {
        issues.push(issue("asset.missing-style", { source: "static", evidence: message }));
      } else if (/脚本/.test(message)) {
        issues.push(issue("asset.missing-script", { source: "static", evidence: message }));
      } else if (/图片/.test(message)) {
        issues.push(issue("asset.missing-image", { source: "static", evidence: message, resolved: repaired }));
      } else {
        issues.push(issue("asset.missing", { source: "static", evidence: message, resolved: repaired }));
      }
    }
  }

  const sourceState = stateText(source);
  const previewState = stateText(previewHtml);
  if (sourceState.invalid) {
    issues.push(issue("content.invalid-card-state", { source: "static", evidence: "data-card-state 不是 JSON 对象" }));
  } else if (sourceState.present && sourceState.emptyValues > 0 && previewState.length === 0) {
    issues.push(issue("content.empty-card-state", { source: "static", evidence: "卡片状态字段为空", resolved: false }));
  } else if (sourceState.present && sourceState.emptyValues > 0 && previewState.length > 0) {
    issues.push(issue("content.empty-card-state", { source: "static", evidence: "卡片状态字段为空，已补示例值", resolved: true, autoFix: "sample" }));
  } else if (previewState.present && previewState.length === 0 && sourceState.length === 0) {
    issues.push(issue("content.empty-card-state", { source: "static", evidence: "预览状态为空", resolved: false }));
  }

  if (hasUnresolvedPlaceholder(source) && hasUnresolvedPlaceholder(previewHtml)) {
    issues.push(issue("content.unresolved-placeholder", { source: "static", evidence: "预览中仍有 {{...}}" }));
  } else if (hasUnresolvedPlaceholder(source)) {
    issues.push(issue("content.unresolved-placeholder", { source: "static", evidence: "原模板含占位符，已用示例值替换", resolved: true, autoFix: "sample" }));
  }

  if (!referenceOnly && !schematic && templatePath && textLength(source) < 2 && !sourceState.present) {
    issues.push(issue("content.empty-preview", { source: "static", evidence: "模板没有可见静态文本" }));
  }

  if (schematic) {
    issues.push(issue("render.preview-fallback", { source: "static", evidence: "使用结构示意预览代替原模板" }));
  }

  if (htmlBytes > 900 * 1024) {
    issues.push(issue("performance.preview-too-large", { source: "static", evidence: `${Math.round(htmlBytes / 1024)} KB` }));
  }

  for (const entry of runtimeIssues || []) {
    if (!entry?.code) continue;
    issues.push(issue(entry.code, { ...entry, source: entry.source || "runtime" }));
  }

  return buildHealth(issues, { repaired });
}

export function buildHealth(issues = []) {
  const deduped = [];
  const seen = new Set();
  for (const entry of issues) {
    const key = `${entry.code}|${entry.evidence || ""}|${entry.selector || ""}|${entry.resolved ? "r" : "o"}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(entry);
  }
  const remaining = deduped.filter((entry) => !entry.resolved && entry.severity !== "info");
  const errors = remaining.filter((entry) => entry.severity === "error");
  const warnings = remaining.filter((entry) => entry.severity === "warn");
  const fixes = deduped.filter((entry) => entry.resolved);
  const info = deduped.filter((entry) => entry.severity === "info");
  const status = errors.length ? "fail" : warnings.length ? "suspect" : fixes.length ? "fixed" : "pass";
  const severity = errors.length ? "error" : warnings.length ? "warn" : "info";
  return {
    version: 1,
    status,
    severity,
    issues: deduped,
    remaining: remaining.length,
    errors: errors.length,
    warnings: warnings.length,
    fixes: fixes.length,
    info: info.length,
    labels: Array.from(new Set(deduped.map((entry) => entry.label))),
  };
}

export function mergeHealth(...parts) {
  const issues = [];
  let repaired = false;
  for (const part of parts) {
    if (!part) continue;
    if (part.repaired) repaired = true;
    issues.push(...(part.issues || []));
  }
  return buildHealth(issues, { repaired });
}

export function embedPreviewHealth(html, health) {
  const payload = {
    version: 1,
    stage: "static",
    status: health?.status || "pass",
    severity: health?.severity || "info",
    issues: health?.issues || [],
  };
  const json = JSON.stringify(payload)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  const attrStatus = String(payload.status).replace(/[^a-z-]/gi, "");
  const attrIssues = Array.from(new Set((health?.issues || []).map((entry) => entry.code)))
    .join(",")
    .replace(/[^a-z0-9.,-]/gi, "");
  let out = String(html || "");
  out = out.replace(/<html\b([^>]*)>/i, `<html$1 data-rs-health="${attrStatus}" data-rs-issues="${attrIssues}">`);
  const script = `<script type="application/json" data-recipe-studio-health>${json}</script>`;
  if (/<\/head>/i.test(out)) {
    out = out.replace(/<\/head>/i, `${script}</head>`);
  } else if (/<html\b([^>]*)>/i.test(out)) {
    out = out.replace(/<html\b([^>]*)>/i, `<html$1><head>${script}</head>`);
  } else {
    out = `<!DOCTYPE html><html><head>${script}</head><body>${out}</body></html>`;
  }
  return out;
}

export function sortIssues(issues = []) {
  return [...issues].sort((a, b) => {
    const severity = (SEVERITY_WEIGHT[b.severity] || 0) - (SEVERITY_WEIGHT[a.severity] || 0);
    return severity || String(a.code).localeCompare(String(b.code));
  });
}
