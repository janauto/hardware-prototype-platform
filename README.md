# PROTO//SIM — PRD 一键生成硬件原型平台

> **导入 PRD → 一键生成可交互硬件原型**
> 硬件板 · 手机 App · 芯片拓扑 · BOM · 固件骨架 —— 每一步生成都能说出理由

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform: Web](https://img.shields.io/badge/Platform-Web-green.svg)]()
[![Version: v2.0.0](https://img.shields.io/badge/Version-v2.0.0-purple.svg)]()
[![Build: None](https://img.shields.io/badge/Build-零构建-orange.svg)]()

---

## 它解决什么问题

硬件项目在打板、写固件**之前**，需求↔选型↔多方对齐的沟通循环是最慢的环节。
PROTO//SIM 把这段"人肉翻译"变成一键生成：

| 输入 | 输出（全部可交互、可修改、可单独导出 JSON） |
|------|------|
| 一份 Markdown PRD | 🔌 虚拟硬件板（拖拽/点击/滑块交互） |
| | 📱 手机 App 界面（iOS/Android/小程序） |
| | ◈ 芯片级拓扑图 + BOM（真实器件：AW313A/IP5389/HUSB238/CW2015…） |
| | ⚙ 联动规则（含新国标安全保护逻辑） |
| | 💾 固件骨架（AW31N SDK，引脚分配+冲突检测+内存预算） |
| | 🧠 **推理链**：每个选型的理由 + 被放弃的备选方案 |

**定位**：架构层决策与共识工具（硬件界的 Figma/v0），不做电气仿真、不出 Gerber。

## 快速开始

```bash
git clone https://github.com/janauto/hardware-prototype-platform.git
cd hardware-prototype-platform
python3 -m http.server 8090     # 或 npm start
# 打开 http://localhost:8090
```

打开即见：示例充电宝 PRD 已自动生成完整原型。

**60 秒体验主线**：
1. 点硬件板上的 **USB-C 口** → 电池充电、状态灯橙色、OLED 显示 CHARGING、App 同步
2. 拖 **温度滑块** 到 46℃ → 过温保护：切断充电 + 红灯 + 蜂鸣 + App 告警（新国标 GB 4943.1 逻辑）
3. 打开右侧 **「推理」页** → 看每步生成的理由、置信度、被放弃的备选方案
4. 选中任意器件 → 属性面板修改（原子化，⌘Z 可撤销）→ 点 🔒 锁定 → 「重新生成」不会覆盖它
5. 打开 **「导出」页** → 硬件/App/联动/BOM/固件/推理链… 每个模块单独下载 JSON

## 核心特性

- **一键生成 + 推理链**：生成不是黑盒 —— 每个组件带"我为什么存在"（`origin.rationale`），每个决策带理由与备选（`trace`）
- **双生成引擎**：内置规则引擎（离线可用）+ LLM 生成器（**填入 API Key 即用**，支持 Anthropic / OpenAI 兼容端点，含校验-回喂重试）
- **原子化修改**：所有编辑都是对单一 JSON 数据源（Prototype IR）的 patch 操作，无限撤销/重做
- **锁定与局部重新生成**：🔒 锁定手工修改的实体，按模块（硬件/App/联动）重新生成时自动保留
- **模块化导出**：10 种独立 JSON 导出 + 整工程存档/回载（`.protosim.json`）
- **真实器件数据**：芯片库来自真实 SDK/Datasheet（杰理 AW31N、英集芯 IP5328/IP5389…），固件生成用真实 API
- **BOM 实料化（compdb）**：一键把参考 BOM 落到 [compdb](https://github.com/janauto/compdb) 61 万件真实库——LCSC 编号/库存/价格 + 8 规则红黄绿校验 + 供应链风险，选型备选与分数进推理链
- **预留扩展切面**：元器件库 Embedding 向量化检索、结构原型（OpenSCAD/KCL）自动生成 —— 见 [AGENT.md](./AGENT.md)

## 接入大模型

界面「推理」页 → 选「大模型生成器」→ ⚙ 配置模型：

| 字段 | 说明 |
|------|------|
| 端点 | Anthropic (Claude) 或任何 OpenAI 兼容端点（中转/Ollama 均可） |
| API Key | 仅存本机 localStorage |
| 模型 | 如 `claude-sonnet-5` / `gpt-4o` |
| Base URL | 留空用官方；本地代理填自己的 |

harness 已内置：组件目录注入（约束生成空间）、JSON 校验、错误回喂自动重试，
以及 **tool-use 循环**——生成过程中模型可调 `search_parts`（compdb 真库检索，BOM 直接接地到
真实器件，带防幻觉校验）与 `validate_plan`（交卷前自检）。
自定义生成引擎只需实现 `GeneratorProvider` 契约并注册一行 —— 见 [AGENT.md §5](./AGENT.md)。

## 接入真实元器件库（BOM 实料化）

让 PRD 生成的原型**真正可落地**：BOM 从"纸上型号"变成可下单的真实器件。

```bash
# 1. 服务端：compdb 仓库内启动（一次即可，数据不出本机）
./comp mcp serve --transport http --port 8420

# 2. 平台：「导出」页 →「⛓ BOM 实料化」→ 实料化
```

产出：每行真实 LCSC 编号/库存/单价，整套 BOM 过 8 条工程校验（电压域/I2C 地址/生命周期…），
单套报价与供应链风险分；选型的 top3 备选和分数写进「推理」页。导出的 `bom.compdb.json`
可直接用 `comp verify` / `comp bom price` 复核。库内弱覆盖的行（电芯/屏模组）保留参考件并注明原因。

## 项目结构

```
src/
├── core/        IR 数据模型 · Store(patch/撤销) · 联动仿真引擎
├── gen/         生成管线 · 规则/LLM 生成器 · 固件生成
├── domain/      组件目录 · 芯片库 · 方案库 · 检索索引 · 示例 PRD
├── modules/     模块化导出器 · 结构原型(预留)
├── services/    compdb 对接：MCP HTTP 客户端 · BOM 实料化
└── ui/          原子操作层 · 渲染 · 面板
tests/           无头回归测试（npm test）
docs/legacy/     v1.0 代码存档
```

架构详解、数据流、全部扩展点 → **[AGENT.md](./AGENT.md)**（AI Agent 协作的唯一入口文档）

## 技术说明

- 纯原生 JavaScript ES Modules，**零构建、零依赖、零框架**
- 单一数据源：任何时刻 `JSON.stringify(ir)` 都是合法存档；渲染是 IR 的纯函数
- 运行时状态（仿真）与设计数据（IR）严格分离：撤销不会撤销一次按键仿真

## 许可证

MIT License © 2026
