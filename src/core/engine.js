/* ============================================================
 * core/engine.js — 联动仿真引擎
 *
 * 事件驱动信号总线：实体发出事件 → 匹配 logic.bindings →
 * 条件门/变换 → 在目标实体上执行 action。
 *
 * 引擎只读 IR（绑定规则），只写 runtime 状态（store.stateOf），
 * 因此仿真过程不产生撤销历史，也不会污染导出的 JSON。
 * ============================================================ */

import { store } from './store.js';
import { findEntity } from './ir.js';
import { getDef } from '../domain/components.js';

let hooks = { onLog: () => {}, onSignal: () => {}, rerender: () => {} };
let running = false;
let simTimer = null;

export function setHooks(h) { hooks = { ...hooks, ...h }; }

function labelOf(entity) {
  return entity.props?.label || entity.props?.title || getDef(entity.type)?.name || entity.type;
}

/** 组件 action 的执行上下文：组件由此触达状态/事件/重绘，而非全局对象 */
function ctxOf(entity) {
  const def = getDef(entity.type);
  return {
    entity,
    state: store.stateOf(entity.id, def.defaultState),
    emit: (event, payload) => emit(entity.id, event, payload, 1),
    rerender: () => hooks.rerender(entity.id),
  };
}

/* ---- 核心：实体发出事件 ---- */
export function emit(entityId, event, payload, depth = 0) {
  if (depth > 12) return; // 防环路
  const ir = store.get();
  const src = findEntity(ir, entityId);
  if (!src) return;

  hooks.onLog(`${labelOf(src)} ▸ ${event}${payload !== undefined && payload !== null ? ' = ' + payload : ''}`, 'event');

  const matches = ir.modules.logic.bindings.filter(b => b.from === entityId && b.event === event);
  if (!matches.length && depth === 0) hooks.onLog(`  (无绑定) ${labelOf(src)}.${event}`, 'muted');

  for (const b of matches) {
    const target = findEntity(ir, b.to);
    if (!target) continue;
    if (b.condition && !evalCond(b.condition, payload)) continue;

    let value = payload;
    if (b.arg !== undefined && b.arg !== '') value = b.arg;
    if (b.transform) {
      try { value = applyTransform(b.transform, payload); } catch { /* 保留原值 */ }
    }
    applyAction(target, b.action, value, depth);
    hooks.onSignal(b);
  }
}

/** payload 数值化：布尔转 0/1（开关类事件的 payload 是布尔值） */
function num(payload) {
  if (typeof payload === 'boolean') return payload ? 1 : 0;
  return parseFloat(payload);
}

/** 条件门：>45  <=20  ==1  != 0 */
export function evalCond(expr, payload) {
  const m = String(expr).trim().match(/^([<>]=?|==|!=)\s*([-\d.]+)$/);
  if (!m) return true;
  const op = m[1], n = parseFloat(m[2]), v = num(payload);
  if (isNaN(v)) return true;
  switch (op) {
    case '>': return v > n; case '>=': return v >= n;
    case '<': return v < n; case '<=': return v <= n;
    case '==': return v == n; case '!=': return v != n;
  }
  return true;
}

/** 变换：模板 {v} / 阈值映射 ">30?高温:正常" / 算术 "*2" "+10" / 其余视为字面量文本 */
export function applyTransform(expr, payload) {
  expr = String(expr).trim();
  if (expr.includes('{v}')) return expr.replace(/\{v\}/g, payload);
  let m = expr.match(/^([<>]=?)\s*([-\d.]+)\s*\?\s*(.*?)\s*:\s*(.*)$/);
  if (m) {
    const [, op, numStr, a, b] = m;
    const n = parseFloat(numStr), v = num(payload);
    const cond = op === '>' ? v > n : op === '>=' ? v >= n : op === '<' ? v < n : v <= n;
    return cond ? a : b;
  }
  m = expr.match(/^([*+\-/])\s*([-\d.]+)$/);
  if (m) {
    const [, op, numStr] = m;
    const n = parseFloat(numStr), v = num(payload);
    if (op === '*') return v * n; if (op === '/') return v / n;
    if (op === '+') return v + n; if (op === '-') return v - n;
  }
  return expr; // 纯文本 transform = 字面量（如 "CHARGING"、"充电中 65W"）
}

function applyAction(entity, action, value, depth) {
  const def = getDef(entity.type);
  if (!def) return;
  const fn = def.actions?.[action];
  const tLabel = labelOf(entity);
  if (fn) {
    fn(ctxOf(entity), value);
    hooks.onLog(`    → ${tLabel}.${action}${value !== undefined && value !== '' ? '(' + value + ')' : ''}`, 'action');
    hooks.rerender(entity.id);
  } else {
    hooks.onLog(`    → ${tLabel}.${action} (未定义动作)`, 'muted');
  }
}

/* ---- 交互辅助：UI 层用来直接改运行时状态并触发事件 ---- */
export function interact(entityId, mutate, event, payload) {
  const ir = store.get();
  const entity = findEntity(ir, entityId);
  if (!entity) return;
  const def = getDef(entity.type);
  const state = store.stateOf(entityId, def.defaultState);
  if (mutate) mutate(state, entity);
  hooks.rerender(entityId);
  if (event) emit(entityId, event, payload !== undefined ? payload : undefined);
}

/* ---- 仿真：传感器自然漂移 ---- */
export function startSim() {
  running = true;
  hooks.onLog('▶ 仿真开始', 'sys');
  simTimer = setInterval(() => {
    const ir = store.get();
    for (const d of ir.modules.hardware.devices) {
      if (!['temp', 'humidity', 'light'].includes(d.type)) continue;
      const def = getDef(d.type);
      const state = store.stateOf(d.id, def.defaultState);
      const drift = Math.sin(Date.now() / 3000 + d.x) * (d.type === 'light' ? 40 : 0.6);
      const nv = Math.round((state.value + drift) * 10) / 10;
      if (Math.abs(nv - state.value) > 0.05) {
        state.value = nv;
        hooks.rerender(d.id);
        emit(d.id, 'change', nv, 1);
      }
    }
  }, 1500);
}

export function stopSim() {
  running = false;
  clearInterval(simTimer);
  simTimer = null;
  hooks.onLog('■ 仿真停止', 'sys');
}

export function isRunning() { return running; }
