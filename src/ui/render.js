/* ============================================================
 * ui/render.js — 视图渲染（纯函数式：IR + runtime state → DOM）
 *
 * 渲染器不持有数据：一切读 store，选中态读 uiState。
 * 全量刷新 renderViewports() 由 store 订阅触发；
 * 仿真中的单实体刷新走 rerenderDevice()（不重建 DOM 树）。
 * ============================================================ */

import { store } from '../core/store.js';
import { entitiesOfViewport, findEntity } from '../core/ir.js';
import { getDef, isAppWidget, isPlatform, PLATFORMS, LIBRARY_GROUPS, CATALOG, esc } from '../domain/components.js';
import * as engine from '../core/engine.js';
import { addEntity, addViewport, removeViewport, toggleMaximize, moveEntity } from './ops.js';

export const uiState = {
  selectedId: null,
  activeVpId: null,
  provider: localStorage.getItem('protosim.provider') || 'rule',
  dragType: null,
};

/** 由 main.js 注入的回调 */
export const hooks = {
  onSelect: () => {},
  flash: () => {},
};

const stateOf = e => store.stateOf(e.id, getDef(e.type).defaultState);

/* ============================================================
 * 左侧组件库
 * ============================================================ */
export function renderLibrary() {
  const el = document.getElementById('library-content');
  el.innerHTML = LIBRARY_GROUPS.map(g => {
    const items = g.types.map(t => {
      const def = getDef(t) || PLATFORMS[t];
      return `<div class="lib-item" draggable="true" data-type="${t}">
          <div class="lib-icon">${def.icon}</div>
          <div><div class="lib-name">${def.name}</div><div class="lib-desc">${def.meta?.desc || def.desc || ''}</div></div>
        </div>`;
    }).join('');
    return `<div class="lib-group" data-group="${g.id}">
        <div class="lib-group-header"><span class="lib-caret">▸</span><span class="lib-group-title">${g.title}</span><span class="lib-count">${g.types.length}</span></div>
        <div class="lib-items">${items}</div>
      </div>`;
  }).join('');

  el.querySelectorAll('.lib-group-header').forEach(h => h.addEventListener('click', () => h.parentElement.classList.toggle('collapsed')));
  el.querySelectorAll('.lib-item').forEach(it => {
    it.addEventListener('dragstart', e => { uiState.dragType = it.dataset.type; e.dataTransfer.effectAllowed = 'copy'; it.style.opacity = '.5'; });
    it.addEventListener('dragend', () => { it.style.opacity = '1'; });
    it.addEventListener('dblclick', () => quickAdd(it.dataset.type));
  });
}

function quickAdd(type) {
  const ir = store.get();
  if (isPlatform(type)) { addViewport('mobile', PLATFORMS[type].style); hooks.flash(`已创建 ${PLATFORMS[type].name} 视口`); return; }
  const wantMobile = isAppWidget(type);
  let vp = ir.viewports.find(v => (wantMobile ? v.type === 'mobile' : v.type === 'hardware'));
  if (!vp) vp = addViewport(wantMobile ? 'mobile' : 'hardware', wantMobile ? 'ios' : null);
  addEntity(type, vp.id, wantMobile ? {} : { x: 30 + Math.random() * 60, y: 30 + Math.random() * 60 });
}

/* ============================================================
 * 视口网格
 * ============================================================ */
export function renderViewports() {
  const ir = store.get();
  const grid = document.getElementById('viewport-grid');
  grid.classList.toggle('has-max', ir.viewports.some(v => v.maximized));

  grid.innerHTML = ir.viewports.map(vp => {
    const typeIcon = { hardware: '🔌', mobile: (vp.style === 'android' ? '📲' : vp.style === 'miniapp' ? '◫' : '📱'), topology: '◈' }[vp.type] || '▢';
    const tag = vp.type === 'mobile' ? (vp.style || 'ios').toUpperCase() : vp.type.toUpperCase();
    return `<div class="viewport ${vp.id === uiState.activeVpId ? 'active' : ''} ${vp.maximized ? 'maximized' : ''}" data-vp="${vp.id}">
        <div class="viewport-head">
          <span class="vp-type-icon">${typeIcon}</span>
          <span class="vp-title">${esc(vp.title)}</span>
          <span class="vp-tag">${tag}</span>
          <button class="vp-ctrl max" data-act="max" title="最大化">${vp.maximized ? '❐' : '▢'}</button>
          <button class="vp-ctrl close" data-act="close" title="关闭">✕</button>
        </div>
        <div class="viewport-body ${vp.type}" data-vp-body="${vp.id}">
          ${renderViewportBody(ir, vp)}
        </div>
      </div>`;
  }).join('');

  ir.viewports.forEach(vp => { if (vp.type === 'topology') drawTopology(vp.id); });
  wireViewportEvents();
}

function renderViewportBody(ir, vp) {
  if (vp.type === 'hardware') {
    const devices = ir.modules.hardware.devices.filter(d => d.vpId === vp.id);
    if (!devices.length) return `<div class="hw-empty"><div class="e-icon">🔌</div><div>拖入组件，或在「PRD」页一键生成</div></div>`;
    return devices.map(renderHwDevice).join('');
  }
  if (vp.type === 'mobile') return renderPhone(ir, vp);
  if (vp.type === 'topology') return `<svg class="topo-svg"></svg><div class="topo-empty" style="display:none">暂无设备</div>`;
  return '';
}

function renderHwDevice(d) {
  const def = getDef(d.type);
  const s = def.size || { w: 90, h: 90 };
  return `<div class="device device-${d.type} ${d.id === uiState.selectedId ? 'selected' : ''} ${d.locked ? 'locked' : ''}" data-device-id="${d.id}"
      style="left:${d.x}px;top:${d.y}px;width:${s.w}px;min-height:${s.h}px">${d.locked ? '<span class="lock-badge" title="已锁定：重新生成时保留">🔒</span>' : ''}${def.render(d, stateOf(d))}</div>`;
}

function renderPhone(ir, vp) {
  const widgets = ir.modules.app.widgets.filter(w => w.vpId === vp.id);
  const body = widgets.length
    ? widgets.map(w => `<div class="app-widget ${w.id === uiState.selectedId ? 'selected' : ''} ${w.locked ? 'locked' : ''}" data-device-id="${w.id}">${w.locked ? '<span class="lock-badge">🔒</span>' : ''}${getDef(w.type).render(w, stateOf(w))}<button class="w-del" data-act="wdel">✕</button></div>`).join('')
    : `<div class="mobile-empty-app">空白 App<br>从下方添加控件</div>`;
  const platName = { ios: 'iOS', android: 'Android', miniapp: '小程序' }[vp.style] || 'App';
  const addBar = ['app_status', 'app_button', 'app_toggle', 'app_gauge', 'app_log']
    .map(t => `<button class="mobile-add-btn" data-add-widget="${t}" data-vp="${vp.id}">＋${getDef(t).name}</button>`).join('');
  return `<div class="phone ${vp.style || 'ios'}">
      <div class="phone-notch"></div>
      <div class="phone-screen">
        <div class="phone-statusbar"><span>9:41</span><span>▮▮▮ ◍</span></div>
        <div class="phone-appbar"><span class="pa-dot"></span><span class="pa-title">${esc(vp.title)}</span><span class="pa-plat">${platName}</span></div>
        <div class="phone-widgets">${body}</div>
        <div class="mobile-add-bar">${addBar}</div>
      </div>
    </div>`;
}

/** 仿真单实体原地刷新（不触发全量重绘） */
export function rerenderDevice(id) {
  const ir = store.get();
  const e = findEntity(ir, id);
  if (!e) return;
  const el = document.querySelector(`[data-device-id="${id}"]`);
  if (!el) return;
  const def = getDef(e.type);
  const lockBadge = e.locked ? '<span class="lock-badge">🔒</span>' : '';
  el.innerHTML = lockBadge + def.render(e, stateOf(e)) + (isAppWidget(e.type) ? '<button class="w-del" data-act="wdel">✕</button>' : '');
  el.classList.add('pulse');
  setTimeout(() => el.classList.remove('pulse'), 500);
}

/* ============================================================
 * 视口交互（事件委托）
 * ============================================================ */
function wireViewportEvents() {
  const grid = document.getElementById('viewport-grid');

  grid.querySelectorAll('.viewport').forEach(vpEl => {
    const vpId = vpEl.dataset.vp;
    vpEl.addEventListener('mousedown', () => {
      uiState.activeVpId = vpId;
      grid.querySelectorAll('.viewport').forEach(v => v.classList.toggle('active', v.dataset.vp === vpId));
    });
    vpEl.querySelector('[data-act="max"]').addEventListener('click', e => { e.stopPropagation(); toggleMaximize(vpId); });
    vpEl.querySelector('[data-act="close"]').addEventListener('click', e => { e.stopPropagation(); removeViewport(vpId); });

    const body = vpEl.querySelector('.viewport-body');
    body.addEventListener('dragover', e => { e.preventDefault(); body.parentElement.classList.add('drop-target'); });
    body.addEventListener('dragleave', () => body.parentElement.classList.remove('drop-target'));
    body.addEventListener('drop', e => handleDrop(e, vpId));
  });

  grid.querySelectorAll('[data-add-widget]').forEach(b => b.addEventListener('click', e => {
    e.stopPropagation();
    addEntity(b.dataset.addWidget, b.dataset.vp);
  }));
  grid.querySelectorAll('[data-act="wdel"]').forEach(b => b.addEventListener('click', e => {
    e.stopPropagation();
    hooks.onDeleteEntity?.(b.closest('[data-device-id]').dataset.deviceId);
  }));

  grid.addEventListener('mousedown', onGridMouseDown);
  grid.addEventListener('click', onGridClick);
  grid.addEventListener('input', onGridInput);
}

function isInteractive(t) {
  return t.closest('[data-emit-down],[data-emit-up],[data-emit-click],[data-emit-toggle],[data-emit-pulse],[data-emit-plug],[data-emit-input],.w-del,.vp-ctrl,[data-add-widget]');
}

function onGridMouseDown(e) {
  const down = e.target.closest('[data-emit-down]');
  if (down) {
    const id = down.closest('[data-device-id]').dataset.deviceId;
    engine.interact(id, s => { if ('pressed' in s) s.pressed = true; }, down.dataset.emitDown);
    const up = () => {
      const upAttr = down.getAttribute('data-emit-up');
      engine.interact(id, s => { if ('pressed' in s) s.pressed = false; }, upAttr || null);
      document.removeEventListener('mouseup', up);
    };
    document.addEventListener('mouseup', up);
    return;
  }
  const dev = e.target.closest('.device');
  if (dev && !isInteractive(e.target)) startDeviceDrag(e, dev);
}

function onGridClick(e) {
  const clickEl = e.target.closest('[data-emit-click]');
  if (clickEl) {
    engine.emit(clickEl.closest('[data-device-id]').dataset.deviceId, clickEl.dataset.emitClick);
    return;
  }
  const tog = e.target.closest('[data-emit-toggle]');
  if (tog) {
    const id = tog.closest('[data-device-id]').dataset.deviceId;
    const ir = store.get();
    const ent = findEntity(ir, id);
    const s = store.stateOf(id, getDef(ent.type).defaultState);
    engine.interact(id, st => st.on = !st.on, tog.dataset.emitToggle, !s.on);
    engine.emit(id, s.on ? 'on' : 'off', s.on); // interact 已翻转 s，此处读到的是新值
    return;
  }
  const pulse = e.target.closest('[data-emit-pulse]');
  if (pulse) {
    const id = pulse.closest('[data-device-id]').dataset.deviceId;
    engine.interact(id, s => s.detected = true, pulse.dataset.emitPulse, true);
    setTimeout(() => engine.interact(id, s => s.detected = false, null), 800);
    return;
  }
  const plug = e.target.closest('[data-emit-plug]');
  if (plug) {
    const id = plug.closest('[data-device-id]').dataset.deviceId;
    const ent = findEntity(store.get(), id);
    const s = store.stateOf(id, getDef(ent.type).defaultState);
    const next = !s.plugged;
    engine.interact(id, st => st.plugged = next, next ? 'plugIn' : 'plugOut', next);
    return;
  }
  const host = e.target.closest('[data-device-id]');
  if (host && !e.target.closest('.w-del')) hooks.onSelect(host.dataset.deviceId);
}

function onGridInput(e) {
  const sl = e.target.closest('[data-emit-input]');
  if (!sl) return;
  const host = sl.closest('[data-device-id]');
  const id = host.dataset.deviceId;
  const ent = findEntity(store.get(), id);
  const key = sl.dataset.stateKey || 'value';
  const val = +sl.value;
  const s = store.stateOf(id, getDef(ent.type).defaultState);
  s[key] = val;
  // 轻量视觉更新（不重建滑块，避免拖动丢焦点）
  const valEl = host.querySelector('.hw-sensor-value');
  if (valEl) {
    const unit = ent.props.unit || '';
    valEl.innerHTML = val.toFixed(ent.type === 'temp' ? 1 : 0) + `<small>${esc(unit)}</small>`;
  }
  const fill = host.querySelector('.battery-fill');
  if (fill) {
    fill.style.width = val + '%';
    fill.style.background = val > 50 ? '#10b981' : val > 20 ? '#fbbf24' : '#ef4444';
    const p = host.querySelector('.battery-pct');
    if (p) p.textContent = Math.round(val) + '%';
  }
  engine.emit(id, sl.dataset.emitInput, val);
}

/* 设备拖动 —— 视觉即时跟随，松手才提交一个 patch（一次撤销单元） */
function startDeviceDrag(e, devEl) {
  e.preventDefault();
  const id = devEl.dataset.deviceId;
  const ir = store.get();
  const d = ir.modules.hardware.devices.find(x => x.id === id);
  if (!d) return;
  hooks.onSelect(id);
  const body = devEl.closest('.viewport-body');
  const bodyRect = body.getBoundingClientRect();
  const sx = e.clientX, sy = e.clientY, ox = d.x, oy = d.y;
  let nx = ox, ny = oy, moved = false;
  function move(ev) {
    nx = Math.max(0, Math.min(ox + (ev.clientX - sx), bodyRect.width - devEl.offsetWidth));
    ny = Math.max(0, Math.min(oy + (ev.clientY - sy), bodyRect.height - devEl.offsetHeight));
    devEl.style.left = nx + 'px';
    devEl.style.top = ny + 'px';
    moved = true;
  }
  function up() {
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    if (moved && (nx !== ox || ny !== oy)) moveEntity(id, nx, ny);
  }
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
}

function handleDrop(e, vpId) {
  e.preventDefault();
  document.querySelectorAll('.viewport').forEach(v => v.classList.remove('drop-target'));
  if (!uiState.dragType) return;
  const type = uiState.dragType;
  uiState.dragType = null;
  const ir = store.get();
  const vp = ir.viewports.find(v => v.id === vpId);

  if (isPlatform(type)) { addViewport('mobile', PLATFORMS[type].style); hooks.flash(`已创建 ${PLATFORMS[type].name} 视口`); return; }
  if (isAppWidget(type)) {
    if (vp.type !== 'mobile') { hooks.flash('APP控件请拖入手机视口', 'warn'); return; }
    addEntity(type, vpId);
  } else {
    if (vp.type !== 'hardware') { hooks.flash('硬件元件请拖入硬件视口', 'warn'); return; }
    const body = e.currentTarget.getBoundingClientRect();
    const s = getDef(type).size || { w: 90, h: 90 };
    addEntity(type, vpId, { x: Math.max(0, e.clientX - body.left - s.w / 2), y: Math.max(0, e.clientY - body.top - s.h / 2) });
  }
}

/* ============================================================
 * 拓扑视图
 * ============================================================ */
export function drawTopology(vpId) {
  const ir = store.get();
  const body = document.querySelector(`[data-vp-body="${vpId}"]`);
  if (!body) return;
  const svg = body.querySelector('.topo-svg');
  const empty = body.querySelector('.topo-empty');

  const nodes = [...ir.modules.hardware.devices, ...ir.modules.app.widgets].map(e => {
    const def = getDef(e.type);
    return { id: e.id, label: e.props.label || e.props.title || def.name, type: e.type, group: def.category };
  });
  const edges = ir.modules.logic.bindings.map(b => ({ from: b.from, to: b.to }));

  if (!nodes.length) { if (empty) empty.style.display = 'flex'; return; }
  if (empty) empty.style.display = 'none';

  const W = body.clientWidth || 400, colW = Math.max(120, (W - 60) / 5);
  const cats = { sensor: 0, power: 1, peripheral: 2, chip: 2, display: 3, app: 4 };
  const colCount = {};
  const pos = {};
  nodes.forEach(n => {
    const c = cats[n.group] ?? 2;
    colCount[c] = colCount[c] || 0;
    const row = colCount[c]++;
    pos[n.id] = { x: 20 + c * colW, y: 30 + row * 64, label: n.label, group: n.group };
  });
  const H = Math.max(body.clientHeight, 30 + Math.max(...Object.values(colCount), 1) * 64 + 30);
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('width', W);
  svg.setAttribute('height', H);

  let edgeHtml = '', nodeHtml = '';
  edges.forEach(e => {
    const a = pos[e.from], b = pos[e.to];
    if (!a || !b) return;
    const x1 = a.x + 110, y1 = a.y + 16, x2 = b.x, y2 = b.y + 16;
    const mx = (x1 + x2) / 2;
    edgeHtml += `<path class="topo-edge" data-from="${e.from}" data-to="${e.to}" d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}"/>`;
  });
  nodes.forEach(n => {
    const p = pos[n.id];
    const def = getDef(n.type);
    nodeHtml += `<g class="topo-node" data-node="${n.id}" transform="translate(${p.x},${p.y})">
        <rect width="110" height="32" rx="6"/>
        <text x="8" y="14">${def.icon} ${esc(String(p.label)).slice(0, 8)}</text>
        <text class="nt-cat" x="8" y="26">${n.group}</text>
      </g>`;
  });
  svg.innerHTML = edgeHtml + nodeHtml;
}

/** 信号流可视化：联动触发时高亮拓扑连线 */
export function flashSignal(b) {
  document.querySelectorAll(`.topo-edge[data-from="${b.from}"][data-to="${b.to}"]`).forEach(p => {
    p.classList.add('live');
    setTimeout(() => p.classList.remove('live'), 600);
  });
  [b.from, b.to].forEach(id => document.querySelectorAll(`.topo-node[data-node="${id}"]`).forEach(g => {
    g.classList.add('live');
    setTimeout(() => g.classList.remove('live'), 600);
  }));
}
