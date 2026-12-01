<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="配方工坊：把 Hana 配方库变成可预览、可整理、可收藏的设计资产">
</p>

# 配方工坊

Hana v2 扩展 App · `recipe-studio` 

把 Hana 配方库变成一整页可预览、可整理、可收藏、可引用的设计资产面板。它直接打开在 Hana 主内容区里，用缩略卡片浏览配方，再把选中的模板交给网页、卡片或前端设计任务。

[下载最新版本](https://github.com/hayou2002/hana-recipe-studio/releases/latest) · [更新记录](./CHANGELOG.md)

## 安装

1. 打开 Latest Release，下载 `app-recipe-studio-X.X.X.zip`。
2. 在 Hana 的扩展安装入口选择这个 zip，完成本地安装。
3. 需要「万物转配方」时，从 [hana-recipe-flow](https://github.com/hayou2002/hana-recipe-flow/releases/latest) 下载 `recipe-flow-X.X.X.skill`，在 Hana 的技能安装入口导入。
4. 从「卡片中心 → 应用」或左侧「配方工坊」打开面板。

最低 Hana 版本为 `1.5.118-beta`。安装后，面板会读取本机 `~/.hanako/recipes`，不会修改配方源文件。工作流技能单独安装，App 包里不携带 `skills/`。

## 能做什么

- **可视化**：读取配方包里的 `SKILL.md`、卡片模板、字段和素材，生成缩略预览；相对 CSS、JS 和图片会内联，缺失素材和空占位符会补全。
- **整理**：先按本地规则补分类、标签和简介，再用 Hana 当前可用模型补中文名称与说明。
- **偏好**：星标收藏的配方会排在列表、模型工具和引用清单前面。
- **引用**：多选配方后复制 Markdown 参考清单，包含模板路径、必填字段和 `@recipe:<id>` 标记。
- **选配**：给一句任务描述，按用途、关键词、分类、类型和收藏打分，返回候选配方、选择理由与排除项。
- **转配方**：配套 `recipe-flow` 技能包，把图片、截图、网页、文章、系统结构或风格描述提炼成标准配方包，并负责从现有配方里选配。
- **结构型配方**：除界面与版式外，也能管理模块图、依赖图、数据流、时序图、ER 图、部署拓扑等架构类模板。
- **批量管理**：当前筛选结果可全选，再批量收藏、移动分类、修复预览或复制引用。

## 架构

- **生成层**：`recipe-flow` 作为独立技能包安装（仓库：[hana-recipe-flow](https://github.com/hayou2002/hana-recipe-flow)），负责提炼素材、按 Hana 契约建包、让工坊登记，并包含只读选配规则。
- **资产层**：`~/.hanako/recipes/<id>/` 下的 `SKILL.md`、`assets/*.card.html` 和可选示例数据；App 只读，不改源文件。
- **工坊层**：`lib/catalog.js` 扫描与分类，`lib/preview.js` 内联素材并生成缩略预览，`lib/preview-health.js` 做渲染体检，`lib/recommend.js` 按意图打分。
- **消费层**：`recommend_recipes` / `list_recipe_cards` / `get_recipe_card` / `get_recipe_reference` 四个模型工具，以及面板里的多选引用。

## 使用流程

1. 搜索名称、标签或模板，也可以按分类和配方包筛选。
2. 点卡片右上角 ★ 收藏，点「详情」查看大图、修改中文名称、说明、分类与备注。
3. 点顶部「整理」处理当前列表；选中配方时只处理选中项。
4. 勾选多个配方后点「复制引用」，把引用清单贴给负责生成卡片的 Agent。
5. 「预览问题」会筛出缺素材或空预览的配方，可用「修复预览」重算。

## 权限与数据

- 声明能力：`app/models.infer`、`app/process.spawn`、`app/tools.expose-to-model`、`app/ui.clipboard-write`。
- 不连接外部服务，也没有网络权限。
- 配方源目录只读；App 通过固定只读子进程读取 `recipes`。
- 收藏、整理结果和预览偏好只写入 `app-data/recipe-studio/preferences.json`。

## 更新与进程

- 只读扫描子进程空闲 45 秒后自动退出，下次刷新再启动；不会在后台长期驻留。
- App 包不包含 `skills/`：Hana 会为 App 自带技能目录挂文件监听，Windows 下这个句柄会阻止整个 App 目录被重命名，导致更新报 `EPERM`。工作流改为独立技能包后，App 可以正常覆盖安装。
- 从 0.0.1 升级到 0.0.2 仍可能遇到一次 `EPERM`，因为旧版自带 `skills/`。先完全退出 Hana，重新打开后立刻安装 0.0.2，再打开「配方工坊」。

## 模型工具

- `recommend_recipes`：按意图推荐 1–8 个配方,返回理由、次选与排除项。
- `list_recipe_cards`：按关键词、分类、配方包或收藏筛选配方。
- `get_recipe_card`：读取单个配方的模板路径、字段、占位符和推荐调用方式。
- `get_recipe_reference`：把多个配方整理成设计参考清单。

## 分类与预览

分类按主要用途判断：交互卡片、对比与决策、数据与报告、流程与指引、架构与流程、图像与插画、配色与风格、版式与构图、资料与凭证、其他。旧版分类会在启动时自动迁移。

配方类型另分 `visual`（界面、版式、图形）与 `structure`（架构、数据流、时序、ER、部署）；结构型配方在 `SKILL.md` 里写 `recipe-type: structure`。

预览状态分为 `pass`、`fixed`、`suspect` 和 `fail`。静态检查覆盖模板、状态与素材；真实渲染检查空白、对比度、溢出、裁切和字号。图片或渐变背景下的文字会标为未判定，不会自动改色。

## 许可

[MIT](./LICENSE)
