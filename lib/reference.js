function clip(text, max) {
  const value = String(text ?? "").replace(/\s+/g, " ").trim();
  return value.length > max ? `${value.slice(0, max)}...` : value;
}

export function buildReferenceMarkdown(items, options = {}) {
  const intent = clip(options.intent || "网页、卡片或前端设计", 120);
  const lines = [
    `# 配方引用 · ${intent}`,
    "",
    "请优先复用下列配方,不要重新发明它们的配色、排版、组件关系和信息层级。需要模板正文时调用 `get_recipe_card`。",
    "",
  ];
  if (items.some((item) => item.favorite)) {
    lines.push("标有 ★ 的是用户偏好的配方,同等条件下应优先使用。", "");
  }
  items.forEach((item, index) => {
    lines.push(`${index + 1}. **${item.name}**${item.favorite ? " ★" : ""} · ${item.category}`);
    if (item.description) lines.push(`   - ${clip(item.description, 180)}`);
    if (item.packageName) lines.push(`   - 配方包:${item.packageName} (\`${item.packageId}\`)`);
    if (item.templatePath) lines.push(`   - 模板:\`${item.templatePath}\``);
    if (item.requiredFields?.length) lines.push(`   - 必填字段:${item.requiredFields.join("、")}`);
    if (item.tags?.length) lines.push(`   - 关键词:${item.tags.join("、")}`);
    lines.push(`   - 引用标记:\`@recipe:${item.id}\``);
    lines.push("");
  });
  lines.push("---");
  lines.push("引用标记仅供本 App 解析;模型应优先使用上面的名称、模板路径和必填字段。");
  return lines.join("\n").slice(0, 14000);
}

export function buildToolRecipe(item) {
  const lines = [
    `配方:${item.name}`,
    `配方包:${item.packageName || item.packageId} (${item.packageId})`,
    `分类:${item.category}`,
    `类型:${item.recipeType === "structure" ? "结构型(架构/流程关系)" : "视觉型(界面/版式)"}`,
  ];
  if (item.description) lines.push(`简介:${item.description}`);
  if (item.templatePath) lines.push(`模板:${item.templatePath}`);
  if (item.requiredFields?.length) lines.push(`必填字段:${item.requiredFields.join("、")}`);
  if (item.fields?.length) lines.push(`可用字段:${item.fields.join("、")}`);
  if (item.placeholders?.length) lines.push(`占位符:${item.placeholders.join("、")}`);
  if (item.favorite) lines.push(`偏好:已收藏${item.favoriteNote ? `,备注:${item.favoriteNote}` : ""}`);
  if (item.issues?.length) {
    lines.push("预览状态:");
    for (const issue of item.issues) lines.push(`- ${issue.message}`);
  }
  if (item.templatePath) {
    const exampleState = {};
    for (const field of (item.requiredFields?.length ? item.requiredFields : item.fields || []).slice(0, 6)) {
      exampleState[field] = field === "body" ? "示例正文" : "示例";
    }
    lines.push("");
    lines.push("推荐调用:");
    lines.push("```js");
    lines.push("show_card({");
    lines.push(`  template: ${JSON.stringify(item.templatePath)},`);
    lines.push("  state: {");
    for (const [key, value] of Object.entries(exampleState)) {
      lines.push(`    ${JSON.stringify(key)}: ${JSON.stringify(value)},`);
    }
    lines.push("  }");
    lines.push("})");
    lines.push("```");
  }
  return lines.join("\n");
}
