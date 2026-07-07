/* ============================================================
 * core/ir.js — Prototype IR（中间表示）
 *
 * 整个平台的单一数据模型。所有生成器、编辑器、导出器、渲染器
 * 都只与这个 JSON 文档交互 —— 这就是"接入模型即可工作"的契约层。
 *
 * 设计原则：
 *  1. 纯 JSON 可序列化：任何时刻 JSON.stringify(ir) 都是合法存档
 *  2. 模块化：modules.* 每个键都能独立导出/导入/重新生成
 *  3. 可追溯：每个实体带 origin（谁生成的、对应哪条需求、理由）
 *  4. 可锁定：locked=true 的实体在重新生成时被保留
 * ============================================================ */

export const IR_SCHEMA = 'proto-sim/ir';
export const IR_VERSION = '2.0';

let seq = 0;
export function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${(++seq).toString(36)}`;
}

/** 创建空工程 */
export function createProject(name = '未命名原型') {
  return {
    schema: IR_SCHEMA,
    version: IR_VERSION,
    meta: {
      id: uid('proj'),
      name,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    /** 原始输入。PRD 全文保留，保证任何生成结果都可回溯到源头 */
    source: {
      prd: { text: '', importedAt: null },
    },
    /** 从 PRD 提取的结构化需求条目（生成的第一步产物） */
    requirements: [],
    /** 视口是"画布"，实体通过 vpId 挂到视口上 */
    viewports: [],
    /** 各原型模块 —— 每个都可独立导出 JSON、独立重新生成 */
    modules: {
      hardware: { devices: [] },
      app: { platform: null, widgets: [] },
      logic: { bindings: [] },
      architecture: { schemeId: null, bom: [], topology: { nodes: [], edges: [] }, rationale: '' },
      firmware: { target: 'AW31N', files: {}, report: null, generatedAt: null },
      /** 结构原型（外壳/机械）—— 预留位，见 modules/structure.js */
      structure: null,
    },
    /** 推理链：每次生成/重新生成追加 ReasoningStep（见 makeTraceStep） */
    trace: [],
  };
}

/**
 * 实体 origin —— 可追溯性的最小单元。
 * by: 'generator:<providerId>' | 'user'
 * reqIds: 对应 requirements[].id
 * rationale: 一句话理由（为什么存在 / 为什么选这个型号）
 */
export function makeOrigin(by, reqIds = [], rationale = '') {
  return { by, reqIds, rationale };
}

/** 硬件设备实体 */
export function makeDevice({ type, vpId, x = 20, y = 20, props = {}, origin, locked = false }) {
  return { id: uid('d'), type, vpId, x, y, props, origin: origin || makeOrigin('user'), locked };
}

/** App 控件实体 */
export function makeWidget({ type, vpId, props = {}, origin, locked = false }) {
  return { id: uid('w'), type, vpId, props, origin: origin || makeOrigin('user'), locked };
}

/** 联动规则实体 */
export function makeBinding({ from, event, to, action, condition = '', transform = '', arg = '', origin, locked = false }) {
  return { id: uid('b'), from, event, to, action, condition, transform, arg, origin: origin || makeOrigin('user'), locked };
}

export function makeViewport({ type, style = null, title }) {
  return { id: uid('v'), type, style, title, maximized: false };
}

/**
 * ReasoningStep —— 推理链的一步。
 * 生成器每做一个决策都应记录：决定了什么、为什么、放弃了什么备选。
 * UI 的「推理」面板逐条展示；重新生成会追加新步骤而非覆盖。
 */
export function makeTraceStep({ stage, title, decision, reasons = [], alternatives = [], confidence = null, providerId = 'rule' }) {
  return {
    id: uid('t'),
    ts: new Date().toISOString(),
    providerId,
    stage,        // 'requirements' | 'architecture' | 'hardware' | 'app' | 'logic' | 'firmware'
    title,        // 短标题，如「选择基础款方案」
    decision,     // 决策内容
    reasons,      // string[] 采用理由
    alternatives, // [{option, whyNot}] 被放弃的备选
    confidence,   // 0~1 或 null
  };
}

/* ---------- 查询辅助 ---------- */

export function allEntities(ir) {
  return [...ir.modules.hardware.devices, ...ir.modules.app.widgets];
}

export function findEntity(ir, id) {
  return allEntities(ir).find(e => e.id === id) || null;
}

export function entitiesOfViewport(ir, vpId) {
  return allEntities(ir).filter(e => e.vpId === vpId);
}

export function findViewport(ir, vpId) {
  return ir.viewports.find(v => v.id === vpId) || null;
}

/** 实体属于哪个模块（决定 patch 路径与删除位置） */
export function moduleOfEntity(ir, id) {
  if (ir.modules.hardware.devices.some(d => d.id === id)) return 'hardware';
  if (ir.modules.app.widgets.some(w => w.id === id)) return 'app';
  return null;
}

/* ---------- 校验 ---------- */

/** 轻量结构校验：加载存档 / LLM 返回结果落库前调用 */
export function validateIR(ir) {
  const errors = [];
  if (!ir || typeof ir !== 'object') return ['IR 不是对象'];
  if (ir.schema !== IR_SCHEMA) errors.push(`schema 应为 ${IR_SCHEMA}`);
  if (!ir.modules) errors.push('缺少 modules');
  else {
    for (const key of ['hardware', 'app', 'logic', 'architecture', 'firmware']) {
      if (!(key in ir.modules)) errors.push(`缺少 modules.${key}`);
    }
  }
  if (!Array.isArray(ir.viewports)) errors.push('viewports 应为数组');
  if (!Array.isArray(ir.trace)) errors.push('trace 应为数组');
  // 绑定引用完整性
  if (ir.modules?.logic?.bindings) {
    const ids = new Set(allEntities(ir).map(e => e.id));
    ir.modules.logic.bindings.forEach(b => {
      if (!ids.has(b.from)) errors.push(`binding ${b.id} 的 from=${b.from} 不存在`);
      if (!ids.has(b.to)) errors.push(`binding ${b.id} 的 to=${b.to} 不存在`);
    });
  }
  return errors;
}
