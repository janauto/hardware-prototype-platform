/* ============================================================
 * ui/ops.js — UI 原子操作层
 *
 * UI 的一切修改动作都收敛到这里，每个函数 = 一组 patch = 一个撤销单元。
 * 属性级修改不经过任何生成器（编辑三层路由的第一层）。
 * ============================================================ */

import { store } from '../core/store.js';
import { makeDevice, makeWidget, makeBinding, makeViewport, moduleOfEntity } from '../core/ir.js';
import { getDef, isAppWidget } from '../domain/components.js';

const ir = () => store.get();

function devicePath(id) {
  const i = ir().modules.hardware.devices.findIndex(d => d.id === id);
  return i > -1 ? `/modules/hardware/devices/${i}` : null;
}
function widgetPath(id) {
  const i = ir().modules.app.widgets.findIndex(w => w.id === id);
  return i > -1 ? `/modules/app/widgets/${i}` : null;
}
export function entityPath(id) { return devicePath(id) ?? widgetPath(id); }

/* ---------- 视口 ---------- */
export function addViewport(type, style = null, title = null) {
  const titles = { hardware: '硬件原型板', mobile: (style === 'android' ? 'Android' : style === 'miniapp' ? '小程序' : 'iOS') + ' 应用', topology: '逻辑拓扑' };
  const vp = makeViewport({ type, style, title: title || titles[type] || type });
  store.apply([{ op: 'add', path: '/viewports/-', value: vp }], `新增${vp.title}视口`);
  return vp;
}

export function removeViewport(vpId) {
  store.tx(draft => {
    const dead = [
      ...draft.modules.hardware.devices.filter(d => d.vpId === vpId),
      ...draft.modules.app.widgets.filter(w => w.vpId === vpId),
    ].map(e => e.id);
    draft.modules.hardware.devices = draft.modules.hardware.devices.filter(d => d.vpId !== vpId);
    draft.modules.app.widgets = draft.modules.app.widgets.filter(w => w.vpId !== vpId);
    draft.modules.logic.bindings = draft.modules.logic.bindings.filter(b => !dead.includes(b.from) && !dead.includes(b.to));
    draft.viewports = draft.viewports.filter(v => v.id !== vpId);
  }, '关闭视口');
}

export function toggleMaximize(vpId) {
  store.tx(draft => {
    const vp = draft.viewports.find(v => v.id === vpId);
    const was = vp.maximized;
    draft.viewports.forEach(v => v.maximized = false);
    vp.maximized = !was;
  }, '切换视口最大化');
}

/* ---------- 实体 ---------- */
export function addEntity(type, vpId, { x = 30, y = 30, props = {} } = {}) {
  const def = getDef(type);
  if (!def) return null;
  const merged = { ...JSON.parse(JSON.stringify(def.defaultProps)), ...props };
  if (isAppWidget(type)) {
    const w = makeWidget({ type, vpId, props: merged });
    store.apply([{ op: 'add', path: '/modules/app/widgets/-', value: w }], `添加 ${def.name}`);
    return w;
  }
  const d = makeDevice({ type, vpId, x, y, props: merged });
  store.apply([{ op: 'add', path: '/modules/hardware/devices/-', value: d }], `添加 ${def.name}`);
  return d;
}

export function removeEntity(id) {
  store.tx(draft => {
    draft.modules.hardware.devices = draft.modules.hardware.devices.filter(d => d.id !== id);
    draft.modules.app.widgets = draft.modules.app.widgets.filter(w => w.id !== id);
    draft.modules.logic.bindings = draft.modules.logic.bindings.filter(b => b.from !== id && b.to !== id);
  }, '删除实体（含相关联动）');
}

export function updateProp(id, key, value) {
  const p = entityPath(id);
  if (!p) return;
  store.apply([{ op: 'replace', path: `${p}/props/${key}`, value }], `修改 ${key}`);
}

export function moveEntity(id, x, y) {
  const p = devicePath(id);
  if (!p) return;
  store.apply([
    { op: 'replace', path: `${p}/x`, value: Math.round(x) },
    { op: 'replace', path: `${p}/y`, value: Math.round(y) },
  ], '移动设备');
}

/** 锁定：重新生成时保留该实体（保护用户手工修改） */
export function toggleLock(id) {
  const p = entityPath(id);
  if (!p) return;
  const entity = ir().modules.hardware.devices.find(d => d.id === id) || ir().modules.app.widgets.find(w => w.id === id);
  store.apply([{ op: 'replace', path: `${p}/locked`, value: !entity.locked }], entity.locked ? '解除锁定' : '锁定实体');
}

/* ---------- 联动 ---------- */
export function addBindingOp(data) {
  const b = makeBinding(data);
  store.apply([{ op: 'add', path: '/modules/logic/bindings/-', value: b }], '新增联动');
  return b;
}

export function removeBinding(id) {
  const i = ir().modules.logic.bindings.findIndex(b => b.id === id);
  if (i > -1) store.apply([{ op: 'remove', path: `/modules/logic/bindings/${i}` }], '删除联动');
}

export function toggleBindingLock(id) {
  const i = ir().modules.logic.bindings.findIndex(b => b.id === id);
  if (i === -1) return;
  const b = ir().modules.logic.bindings[i];
  store.apply([{ op: 'replace', path: `/modules/logic/bindings/${i}/locked`, value: !b.locked }], b.locked ? '解锁联动' : '锁定联动');
}
