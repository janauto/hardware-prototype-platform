/* ============================================================
 * gen/providers/registry.js — 生成器注册表
 *
 * GeneratorProvider 契约（实现它 = 接入一种生成引擎）：
 *   {
 *     id: string,            // 'rule' | 'llm' | 自定义
 *     name: string,          // 展示名
 *     needsConfig?: boolean, // 是否需要用户配置（API Key 等）
 *     async generate({ prdText, context }): Promise<GenerationPlan>
 *   }
 *
 * GenerationPlan（所有生成器的统一输出，管线据此落库）：
 *   {
 *     projectName: string,
 *     requirements: [{ id, text, kind }],        // kind: hardware|host|interaction|constraint|other
 *     architecture: { schemeId|null, rationale, alternatives:[{option, whyNot}] },
 *     hardware: [{ key, type, props?, reqIds, rationale }],
 *     app: { platform, widgets:[{ key, type, props?, reqIds, rationale }] } | null,
 *     bindings: [{ from, event, to, action, condition?, transform?, arg?, rationale? }], // from/to 用 key 引用
 *     trace: [{ stage, title, decision, reasons, alternatives, confidence }]
 *   }
 *
 * key 是 plan 内部的临时引用名（如 'battery1'），落库时由管线换成真实实体 id。
 * ============================================================ */

const providers = new Map();

export function registerProvider(p) {
  if (!p?.id || typeof p.generate !== 'function') throw new Error('Provider 必须有 id 和 generate()');
  providers.set(p.id, p);
}

export function getProvider(id) { return providers.get(id) || null; }
export function listProviders() { return [...providers.values()]; }

/** plan 结构校验：不合格的 plan 不允许进入落库阶段（对 LLM 输出尤其重要） */
export function validatePlan(plan) {
  const errors = [];
  if (!plan || typeof plan !== 'object') return ['plan 不是对象'];
  if (!Array.isArray(plan.hardware)) errors.push('缺少 hardware 数组');
  if (!Array.isArray(plan.bindings)) errors.push('缺少 bindings 数组');
  if (!Array.isArray(plan.requirements)) errors.push('缺少 requirements 数组');
  const keys = new Set((plan.hardware || []).map(h => h.key));
  (plan.app?.widgets || []).forEach(w => keys.add(w.key));
  (plan.bindings || []).forEach((b, i) => {
    if (!keys.has(b.from)) errors.push(`bindings[${i}].from="${b.from}" 未在 hardware/widgets 中定义`);
    if (!keys.has(b.to)) errors.push(`bindings[${i}].to="${b.to}" 未在 hardware/widgets 中定义`);
  });
  return errors;
}
