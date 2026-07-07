# AGENT.md — PROTO//SIM v2.0 协作与扩展指南

> 本文件是 AI Agent（以及人类开发者）改造本项目的**唯一入口文档**。
> 读完本文件即可：理解数据流、定位任意功能的代码、按预留切面扩展新能力。

---

## 1. 产品定位

**PRD 一键生成硬件原型平台**：导入产品需求文档 → 一键生成可交互的硬件板 / 手机 App / 芯片拓扑 / BOM / 固件骨架，每一步生成都带**推理链**（为什么选它、放弃了什么备选），生成结果可**原子化修改**、可**按模块独立导出 JSON**、可**按模块重新生成**（锁定的部分保留）。

定位边界（来自市场调研，勿偏离）：
- ✅ **架构层决策工具**（对标 Figma/v0 的心智）：交付选型合理性、交互逻辑、BOM 与共识
- ❌ **不做电气仿真/布线**（不与 Flux/Quilter 竞争）：不做寄存器级调试、不出 Gerber
- 首要用户：方案公司售前/FAE、硬件 PM；"生成理由可解释"是信任护城河，永远是第一公民

调研全文（含竞品技术拆解与 10 条技术启示）：
- `OBVault/调研/2026_07_PRD一键生成硬件原型平台市场调研.md`
- `OBVault/调研/2026_07_PRD一键生成原型工具竞品技术调研.md`

## 2. 运行与测试

```bash
# 启动（零构建，纯 ES Modules，必须走 http 服务）
python3 -m http.server 8090        # 打开 http://localhost:8090
# 或用 .claude/launch.json 里的 preview 配置

# 无头回归测试（改核心代码后必须跑）
node tests/test-pipeline.mjs       # 覆盖：生成/patch/撤销/锁定/仿真/固件/导出
```

## 3. 架构总览

```
PRD 文本
   │  provider.generate()            ← 生成器可插拔（切面①）
   ▼
GenerationPlan（统一中间产物：组件+绑定+架构+推理链，key 引用）
   │  pipeline.runGeneration()       ← 校验 → 事务落库，尊重 locked
   ▼
Prototype IR（单一 JSON 数据源 · src/core/ir.js）
   │                                     ├─ 修改：store.apply(patch) / store.tx()（原子化，可撤销）
   │                                     ├─ 仿真：engine 只写 runtime state（不污染 IR/撤销栈）
   ▼                                     └─ 渲染：render.js 纯函数 IR→DOM
模块化输出（切面④）
   ├─ hardware / app / logic / architecture / requirements / trace  → 独立 JSON
   ├─ firmware（gen/firmware.js 纯函数派生：引脚分配/冲突/内存预算）
   └─ structure（预留：modules/structure.js）
```

```
src/
├── main.js                 # 装配入口：注册 provider、接引擎钩子、绑工具栏
├── core/
│   ├── ir.js               # ★ IR schema：createProject/makeDevice/makeBinding/makeTraceStep/validateIR
│   ├── store.js            # ★ 单一数据源：apply(patch)/tx/undo/redo/subscribe + runtime state
│   └── engine.js           # 联动仿真：emit→bindings→条件门/变换→action
├── gen/
│   ├── pipeline.js         # ★ plan→IR 落库（locked 保留、按模块 scope、trace 追加）
│   ├── firmware.js         # IR→AW31N 固件（引脚分配/冲突检测/内存预算）
│   └── providers/
│       ├── registry.js     # ★ Provider 契约 + GenerationPlan schema + validatePlan
│       ├── rule.js         # 内置规则生成器（离线兜底/地板）
│       └── llm.js          # LLM 生成器（Anthropic/OpenAI 兼容，校验-回喂重试环）
├── domain/
│   ├── components.js       # ★ 组件目录（meta 别名/标签 = 检索与向量化语料）
│   ├── chips.js            # 真实芯片库（AW313A/IP5328/IP5389 + 外围件 + 代码模板）
│   ├── architectures.js    # 产品方案库（BOM+拓扑+信号流）+ recommendArchitecture()
│   ├── library-index.js    # ★ 元器件检索：词法通道 + Embedding 通道（预留切面②）
│   └── samples.js          # 示例 PRD（Demo 即数据，无硬编码构建）
├── modules/
│   ├── exporters.js        # ★ 模块化导出注册表 EXPORTERS
│   └── structure.js        # 结构原型预留（切面③，已含约束推导）
├── services/
│   ├── compdb-client.js    # compdb MCP 最小客户端（streamable HTTP，零依赖 fetch）
│   └── compdb-materialize.js # ★ BOM 实料化：参考 BOM → 61 万件真实库（切面⑤，已接通）
└── ui/
    ├── ops.js              # ★ UI 原子操作层（一切修改收敛为 patch）
    ├── render.js           # 视口/设备/手机/拓扑渲染（纯函数）+ 交互事件
    └── panels.js           # 右侧五页签：属性/联动/PRD/推理/导出
docs/legacy/                # v1.0 原始代码存档（仅供考古，勿引用）
```

## 4. 核心概念

### 4.1 Prototype IR（唯一事实源）
```js
{
  schema: 'proto-sim/ir', version: '2.0',
  meta: { id, name, createdAt, updatedAt },
  source: { prd: { text, importedAt } },        // PRD 原文永远保留
  requirements: [{ id:'R1', text, kind }],      // 结构化需求条目（可追溯锚点）
  viewports: [{ id, type:'hardware|mobile|topology', style, title }],
  modules: {
    hardware:     { devices: [Entity] },
    app:          { platform, widgets: [Entity] },
    logic:        { bindings: [Binding] },
    architecture: { schemeId, rationale, alternatives, bom, topology, signal_flows },
    firmware:     { target:'AW31N', files, report, generatedAt },   // 派生缓存
    structure:    null,                          // 预留
  },
  trace: [ReasoningStep],                        // 推理链，只追加不覆盖
}
```

**Entity**（device/widget 同构）：`{ id, type, vpId, x, y, props, origin, locked }`
- `origin = { by:'generator:rule|generator:llm|user', reqIds:[...], rationale }` —— 每个实体都能回答"我为什么存在"
- `locked: true` —— 重新生成时保留（用户手工修改的保护机制）
- 运行时状态（LED 亮灭、SOC 等）**不在 IR 里**，在 `store.runtime`（Map），所以撤销不会撤销仿真、导出的 JSON 永远干净

**ReasoningStep**：`{ stage, title, decision, reasons[], alternatives[{option, whyNot}], confidence, providerId, ts }`
—— 结构化字段而非自由文本：同时服务 UI 展示、重新生成时的约束继承、需求变更影响追踪。

### 4.2 修改的三层路由（务必遵守）
1. **属性级修改**：直接 `store.apply(patch)` / `ui/ops.js`，**不经过任何生成器**
2. **模块级重新生成**：`runGeneration({ scope:'hardware|app|logic' })`，locked 实体保留
3. **全量重新生成**：`scope:'all'`，同样尊重 locked

所有落库修改必须经过 `store.apply()`（JSON-Patch 风格 ops）或 `store.tx()`（事务），**禁止直接改 `store.get()` 返回的对象**——那会绕过撤销栈与订阅刷新。

### 4.3 GenerationPlan（生成器的统一输出）
见 `gen/providers/registry.js` 顶部注释。要点：plan 内部用 `key` 互相引用，落库时由 pipeline 换成真实实体 id；`validatePlan()` 不通过的 plan 不允许落库。

---

## 5. 扩展切面（为之后的扩展预留的位置）

### 切面① 接入大模型（已就绪，填 Key 即用；已升级 tool-use 循环）
UI 路径：「推理」页 → 选「大模型生成器」→「⚙ 配置模型」→ 填 vendor/API Key/模型名 → 一键生成。
harness 已完成：目录注入 prompt（约束生成空间，杜绝幻觉组件）、JSON 容错解析、`validatePlan` + 组件类型合法性检查、**失败带错误清单回喂重试**（v0 AutoFix 模式）。

v2.1 起为 **tool-use 循环**（路线图 P1 完成，双端点 Anthropic/OpenAI 均支持）：
- `search_parts`：生成过程中检索 compdb 真实器件（切面② parts 通道可达时自动注入），
  plan 可携带**接地 BOM**（`architecture.bom` 行带 `compdb:{ident,...}`），管线优先落库它
- `validate_plan`：与落库校验同源的自检工具，模型先自检再交卷
- **接地防幻觉**：BOM 行引用的 `compdb.ident` 必须出自本轮 `search_parts` 返回，
  否则剥掉 compdb 字段降级为参考件并记入 trace（`groundBom()`，tests/test-llm-tooluse.mjs 有全覆盖）

**新增自定义生成器**（任何引擎：本地模型/多 Agent/云服务）：
```js
// 1. 实现契约（src/gen/providers/my.js）
export const myProvider = {
  id: 'my', name: '我的生成器', needsConfig: false,
  async generate({ prdText, onStatus }) { return /* GenerationPlan */; }
};
// 2. 注册（src/main.js）
registerProvider(myProvider);   // UI 自动出现选项，其余零改动
```

### 切面② 元器件库检索（parts 通道已接 compdb；Embedding 通道预留）
入口：`src/domain/library-index.js`。**两个层次**：
- **组件类型检索**（词法+向量）：往画布摆什么 —— Embedding 通道见下
- **真实器件检索**（parts 通道，已接通）：BOM 里买什么 ——
  `setPartsBackend(compdbPartsBackend())` 已在 main.js 注册（惰性连接），
  `searchParts(query)` 走 compdb 61 万件 FTS；消费方：llm.js 的 `search_parts` 工具

实现 `EmbeddingBackend` 并注入即启用混合检索：
```js
import { setEmbeddingBackend } from './domain/library-index.js';
await setEmbeddingBackend({
  id: 'my-embedder',
  async embed(texts) { /* 调用任意 embedding API，返回归一化向量 number[][] */ }
});
// 之后 search('监测电池温度防止过热') 自动 词法+向量 融合排序
```
- 语料已备好：每个组件的 `meta.{desc,aliases,tags,realParts}`（`corpusOf(type)`）
- 演进路线（照 ECLASS 论文实践）：组件"规范化 JSON 属性卡"作为嵌入对象 →
  LLM 查询重写 → 向量召回 → 硬约束过滤（电压/封装/库存）→ rerank
- 数据源建议：立创商城 API（`open.lcsc.com`，国内可购性）+ Nexar GraphQL（参数/价格）
- 「一键填充」= PRD 逐条需求 → `search()` → `ops.addEntity()`，全部积木已在

### 切面③ 结构原型（外壳/机械，配合硬件原型）
入口：`src/modules/structure.js`。技术决策已定（勿走 text-to-mesh 路线）：
**输出参数化代码（OpenSCAD 或 Zoo KCL）**，保证可再生成、可参数修改。
- `deriveConstraints(ir)` 已实现：从硬件模块确定性推导板轮廓、USB 开孔、按键/屏透出位
- 待接入：约束+风格参数 → 生成器产出 OpenSCAD/KCL → 浏览器渲染（openscad-wasm）或 Zoo API
- IR 挂载点：`ir.modules.structure = { engine, params, constraints, code }`
- 完成后在 `exporters.js` 注册 `structure` 导出器、在 `panels.js` 加预览即可

### 切面④ 新增模块导出器
```js
// src/modules/exporters.js 的 EXPORTERS 表加一项：
myformat: {
  name: 'Wokwi 工程', desc: '导出 diagram.json 复用 Wokwi 仿真生态',
  build: ir => ({ filename: 'diagram.json', data: /* 转换逻辑 */ }),
},
// 「导出」面板自动出现卡片，零 UI 改动
```

### 切面⑤ BOM 实料化（compdb 元器件库，已接通）

把架构模块的**参考 BOM**（纸上型号）落到 compdb 的 61 万件真实库：
可买（LCSC 编号/库存/价格阶梯）、可校验（8 规则红黄绿）、可评估（供应链风险分）。

```bash
# 服务端（compdb 仓库内，一次性启动）
./comp mcp serve --transport http --port 8420    # 端点 http://127.0.0.1:8420/mcp
# 平台侧：「导出」页 →「⛓ BOM 实料化」→ 点「实料化」
```

数据流（全部经 `services/`，UI 只做触发与展示）：

```
architecture.bom（参考件）
  │  classifyRow()：×N 数量解析 + 型号 token + 品类映射（纯函数）
  ├─ 锚定通道：search_components(型号) → 精确落到真实件
  ├─ 选型通道：select_bom(spec)      → 确定性求解（top3 备选 + 分数 → trace.alternatives）
  ▼
verify_bom（红黄绿）+ price_bom + bom_risk
  │  applyMaterialization()：一个事务 = 一次撤销单元
  ▼
architecture.bom 回填（保留行 id → 拓扑引用不断）+ architecture.compdb 汇总 + trace 追加
```

**边界（刻意为之，勿"顺手"扩大）**：
- 映射不到且锚定不中的行（电芯/屏模组等库内弱覆盖品类）保留参考件并写明原因，**绝不盲选**
- 只读集成：不调用 `add_private_component`，浏览器不写真实库
- 实料化选出的 MCU **不改变**固件生成目标（固件仍绑 AW31N，见「新增固件生成目标」）
- IR 尚无引脚级电气层，电压域从架构方案 `power` 字段推导；verify 黄级=数据不足，如实呈现
- compdb server 未启动 → 按钮报错并给启动指引，平台其余功能不受影响

导出：「实料 BOM（compdb）」导出 `bom.compdb.json`（compdb Bom 契约；JSON 即 YAML，
可直接 `comp verify` / `comp bom price` 复核）。测试：`node tests/test-compdb-bom.mjs`（mock client，离线）。

### 新增组件（元器件/App 控件）
在 `src/domain/components.js` 的 `HARDWARE` / `APP_WIDGETS` 加一项：
```js
gps: {
  kind: 'hardware', category: 'sensor', icon: '📡', name: 'GPS模块',
  meta: { desc: 'UART NMEA 定位', aliases: ['gps', '定位', '北斗'], tags: ['sensor','uart'] },
  size: { w: 120, h: 100 },
  defaultProps: { iface: 'UART', baud: 9600 },
  defaultState: { lat: 0, lng: 0 },
  events: ['fix'],                       // 能发出的事件
  actions: { set: (c, v) => { ... } },   // 能接收的动作，c = {entity, state, emit, rerender}
  render(e, s) { return `<div>...</div>`; },  // 复用 styles.css 类名
},
```
- `meta.aliases` 同时驱动：规则生成器 PRD 匹配 + 未来向量化语料，**必须写全中文别名**
- 组件内**禁止**触碰全局对象，只能用 action ctx —— 这是组件可测试/可替换的前提
- 加进 `LIBRARY_GROUPS` 对应分组后左侧面板自动出现

### 新增芯片 / 产品方案
- 芯片：`src/domain/chips.js` 的 `CHIP_DATABASE`（含 `gpio_pins.recommend` 则固件生成器自动用它分配引脚）
- 方案：`src/domain/architectures.js` 的 `ARCHITECTURES`（bom+topology+signal_flows），
  并按需扩展 `recommendArchitecture()` 的推荐逻辑；规则/LLM 生成器都会自动读到新方案

### 新增固件生成目标（ESP32/STM32…）
`src/gen/firmware.js` 目前绑定 AW31N。扩展方法：把 `generateFirmware(ir)` 改为
`generateFirmware(ir, target)`，按 target 分派到各自的 `genBoardConfig/genAppMain`
模板集；芯片数据从 `chips.js` 取。UI 只需在导出面板加 target 选择。

---

## 6. 设计守则（AI Agent 修改代码前必读）

1. **IR 是唯一事实源**：渲染是 IR 的纯函数；任何"改了界面但没改 IR"的实现都是错的
2. **一切落库修改走 patch/事务**：保证可撤销、可订阅刷新；仿真状态走 `store.stateOf()`
3. **生成必须可解释**：新生成逻辑必须给每个产物写 `origin.rationale`、给每个决策记 `trace`——没有理由的生成是产品定位级别的回退
4. **尊重 locked**：任何重新生成/批量操作不得覆盖 `locked:true` 的实体与绑定
5. **Demo 即数据**：新示例 = `samples.js` 加一段 PRD 文本，禁止手写构建代码
6. **零构建**：不引入打包器/框架；纯 ES Modules + 原生 DOM；外部依赖只允许通过明确的切面（provider/embedding backend）以 fetch 形式接入
7. **改核心必跑测试**：`node tests/test-pipeline.mjs` 全绿才算完成

## 7. 路线图（按调研优先级排序）

- [ ] **P0 分享即传播**：只读分享链接（IR 序列化进 URL hash 或粘贴到静态托管），对标 Figma 链接在"客户-方案商"间流转
- [ ] **P0 校验-修复环加深**：I2C 地址冲突、电平匹配、供电预算 ERC（华秋DFM 式"大项/细项+参数模板"组织）
- [ ] **P1 引脚级连接**：实体加 `pins[]`（name/role/direction），bindings 之外增加电气连接层，向 Wokwi `part:pin` 四元组看齐 → Wokwi 兼容导出
- [x] **P1 LLM tool-use 化**：工具循环（search_parts/validate_plan）+ BOM 接地防幻觉（applyPatch 工具待做）
- [ ] **P1 新国标合规检查器**：充电宝模板显性卖点（2025-2026 换代窗口）
- [x] **BOM 实料化：compdb 元器件库对接**（切面⑤）——61 万件真实库存/价格/风险 + 8 规则校验
- [ ] **P2 元器件库向量化 + 立创商城 API**（切面②，可复用 compdb 的 search_components 通道）
- [ ] **P2 结构原型 OpenSCAD 生成**（切面③）
- [ ] **P2 多方案并行生成对比**（Quilter"多候选+评分"交互）

## 8. 版本历史 / 旧代码

- v2.0 重构说明见 `CHANGELOG.md`；v1.0 单文件架构代码存档于 `docs/legacy/`（勿引用，仅考古）
