/* ============================================================
 * gen/pipeline.js — 生成管线
 *
 * provider.generate() 产出 GenerationPlan（纯数据），
 * 管线负责把 plan **落库**为 IR：建视口、实例化实体、连接绑定、
 * 快照架构方案、追加推理链 —— 全部在一个事务里完成（一次撤销可回退）。
 *
 * 关键行为：
 *  - locked=true 的实体在重新生成时被保留（用户手工修改不被冲掉）
 *  - 支持按模块重新生成：hardware / app / logic / all
 *  - plan 内部用 key 引用，落库时统一换成真实实体 id
 * ============================================================ */

import { store } from '../core/store.js';
import { makeDevice, makeWidget, makeBinding, makeViewport, makeOrigin, makeTraceStep } from '../core/ir.js';
import { getDef } from '../domain/components.js';
import { getArchitecture } from '../domain/architectures.js';
import { getProvider, validatePlan } from './providers/registry.js';

/** 简单栅格布局：按组件实际尺寸流式排布 */
function layout(devices) {
  let x = 26, y = 26, rowH = 0;
  const MAX_W = 470;
  for (const d of devices) {
    const s = getDef(d.type)?.size || { w: 90, h: 90 };
    if (x + s.w > MAX_W && x > 26) { x = 26; y += rowH + 34; rowH = 0; }
    d.x = x; d.y = y;
    x += s.w + 34;
    rowH = Math.max(rowH, s.h);
  }
}

/**
 * 生成 / 重新生成。
 * @param {string} prdText   PRD 全文
 * @param {string} providerId 'rule' | 'llm'
 * @param {'all'|'hardware'|'app'|'logic'} scope 重新生成范围
 * @param {(msg:string)=>void} onStatus 进度回调
 */
export async function runGeneration({ prdText, providerId = 'rule', scope = 'all', onStatus = () => {} }) {
  const provider = getProvider(providerId);
  if (!provider) throw new Error(`未知生成器: ${providerId}`);

  onStatus(`${provider.name} 分析 PRD 中…`);
  const plan = await provider.generate({ prdText, onStatus });
  const planErrors = validatePlan(plan);
  if (planErrors.length) throw new Error('生成计划校验失败: ' + planErrors.join('; '));

  onStatus('落库中…');
  const origin = (item) => makeOrigin(`generator:${providerId}`, item.reqIds || [], item.rationale || '');
  const label = scope === 'all' ? `一键生成（${provider.name}）` : `重新生成 ${scope}（${provider.name}）`;

  store.tx(draft => {
    const keyMap = new Map();   // plan key -> 实体 id
    const usedIds = new Set();  // 已被 keyMap 占用的现有实体（避免两 key 映射到同一实体）

    /** 把 plan key 关联到现有同类型实体（重生成局部模块时复用现有 id） */
    const bindKeysToExisting = (items, pool) => {
      for (const it of items) {
        const hit = pool.find(e => e.type === it.type && !usedIds.has(e.id));
        if (hit) { keyMap.set(it.key, hit.id); usedIds.add(hit.id); }
      }
    };

    if (scope === 'all') {
      draft.meta.name = plan.projectName || draft.meta.name;
      draft.source.prd = { text: prdText, importedAt: new Date().toISOString() };
      draft.requirements = plan.requirements || [];
    }

    /* ---- 硬件模块 ---- */
    if (scope === 'all' || scope === 'hardware') {
      let hwVp = draft.viewports.find(v => v.type === 'hardware');
      if (!hwVp) { hwVp = makeViewport({ type: 'hardware', title: '硬件原型板' }); draft.viewports.push(hwVp); }
      hwVp.title = (plan.projectName || '硬件') + ' · 本体';

      const kept = draft.modules.hardware.devices.filter(d => d.locked);
      kept.forEach(d => usedIds.add(d.id));
      const removedIds = draft.modules.hardware.devices.filter(d => !d.locked).map(d => d.id);
      const fresh = [];
      for (const h of plan.hardware) {
        // locked 的同类型实体视为已满足该 plan 项
        const lockedHit = kept.find(d => d.type === h.type && !keyMap.has(h.key) && ![...keyMap.values()].includes(d.id));
        if (lockedHit) { keyMap.set(h.key, lockedHit.id); continue; }
        const dev = makeDevice({ type: h.type, vpId: hwVp.id, props: { ...getDef(h.type).defaultProps, ...(h.props || {}) }, origin: origin(h) });
        keyMap.set(h.key, dev.id);
        fresh.push(dev);
      }
      layout([...kept, ...fresh]);
      draft.modules.hardware.devices = [...kept, ...fresh];
      // 清掉指向已删除设备的绑定
      draft.modules.logic.bindings = draft.modules.logic.bindings.filter(
        b => !removedIds.includes(b.from) && !removedIds.includes(b.to));
    } else {
      bindKeysToExisting(plan.hardware, draft.modules.hardware.devices);
    }

    /* ---- App 模块 ---- */
    if (scope === 'all' || scope === 'app') {
      if (plan.app) {
        let mVp = draft.viewports.find(v => v.type === 'mobile');
        if (!mVp) { mVp = makeViewport({ type: 'mobile', style: plan.app.platform, title: (plan.projectName || '') + ' App' }); draft.viewports.push(mVp); }
        mVp.style = plan.app.platform;
        const kept = draft.modules.app.widgets.filter(w => w.locked);
        kept.forEach(w => usedIds.add(w.id));
        const removedIds = draft.modules.app.widgets.filter(w => !w.locked).map(w => w.id);
        const fresh = [];
        for (const w of plan.app.widgets) {
          const lockedHit = kept.find(k => k.type === w.type && ![...keyMap.values()].includes(k.id));
          if (lockedHit) { keyMap.set(w.key, lockedHit.id); continue; }
          const widget = makeWidget({ type: w.type, vpId: mVp.id, props: { ...getDef(w.type).defaultProps, ...(w.props || {}) }, origin: origin(w) });
          keyMap.set(w.key, widget.id);
          fresh.push(widget);
        }
        draft.modules.app.platform = plan.app.platform;
        draft.modules.app.widgets = [...kept, ...fresh];
        draft.modules.logic.bindings = draft.modules.logic.bindings.filter(
          b => !removedIds.includes(b.from) && !removedIds.includes(b.to));
      } else if (scope === 'all') {
        draft.modules.app = { platform: null, widgets: [] };
        draft.viewports = draft.viewports.filter(v => v.type !== 'mobile');
      }
    } else if (plan.app) {
      bindKeysToExisting(plan.app.widgets, draft.modules.app.widgets);
    }

    /* ---- 联动模块 ---- */
    if (scope === 'all' || scope === 'logic' || scope === 'hardware' || scope === 'app') {
      const kept = draft.modules.logic.bindings.filter(b => b.locked);
      const keptPairs = new Set(kept.map(b => `${b.from}|${b.event}|${b.to}|${b.action}`));
      const fresh = [];
      for (const b of plan.bindings) {
        const from = keyMap.get(b.from), to = keyMap.get(b.to);
        if (!from || !to) continue; // 对应实体不存在（如被锁定删除）则跳过
        const sig = `${from}|${b.event}|${to}|${b.action}`;
        if (keptPairs.has(sig)) continue;
        fresh.push(makeBinding({
          from, event: b.event, to, action: b.action,
          condition: b.condition || '', transform: b.transform || '', arg: b.arg || '',
          origin: origin(b),
        }));
      }
      draft.modules.logic.bindings = [...kept, ...fresh];
    }

    /* ---- 架构模块（BOM/拓扑快照，可独立编辑与导出） ---- */
    if ((scope === 'all') && plan.architecture) {
      const scheme = plan.architecture.schemeId ? getArchitecture(plan.architecture.schemeId) : null;
      // plan 可携带接地 BOM（如 LLM 经 compdb search_parts 查到的真实件），优先于方案库快照
      const planBom = Array.isArray(plan.architecture.bom) && plan.architecture.bom.length
        ? plan.architecture.bom : null;
      draft.modules.architecture = {
        schemeId: plan.architecture.schemeId,
        rationale: plan.architecture.rationale || '',
        alternatives: plan.architecture.alternatives || [],
        bom: JSON.parse(JSON.stringify(planBom || (scheme ? scheme.bom : []))),
        topology: scheme ? JSON.parse(JSON.stringify(scheme.topology)) : { nodes: [], edges: [] },
        signal_flows: scheme ? JSON.parse(JSON.stringify(scheme.signal_flows || [])) : [],
      };
    }

    /* ---- 推理链（追加，不覆盖） ---- */
    for (const t of plan.trace || []) {
      draft.trace.push(makeTraceStep({ ...t, providerId }));
    }
    draft.modules.firmware.generatedAt = null; // 设计已变，固件缓存失效
  }, label);

  store.resetRuntime();
  return plan;
}
