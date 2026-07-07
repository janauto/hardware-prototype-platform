/* ============================================================
 * main.js — 应用入口：装配所有模块
 *
 * 装配关系（谁依赖谁一目了然，也是 AGENT.md 的导航图）：
 *   store(单一数据源) ←订阅— main —初始化→ 渲染/面板/引擎
 *   engine 钩子 → 渲染层（单实体刷新/拓扑高亮/日志）
 *   providers 注册 → pipeline → store.tx 落库
 * ============================================================ */

import { store } from './core/store.js';
import * as engine from './core/engine.js';
import { registerProvider } from './gen/providers/registry.js';
import { ruleProvider } from './gen/providers/rule.js';
import { llmProvider } from './gen/providers/llm.js';
import { SAMPLE_POWERBANK } from './domain/samples.js';
import { renderLibrary, renderViewports, rerenderDevice, flashSignal, uiState, hooks } from './ui/render.js';
import * as panels from './ui/panels.js';
import { runGeneration } from './gen/pipeline.js';

/* ---------- 生成器注册（新增生成器只需在此 register） ---------- */
registerProvider(ruleProvider);
registerProvider(llmProvider);

/* ---------- 切面②：真实器件检索后端（compdb，惰性连接，不可达时消费方自行降级） ---------- */
import { setPartsBackend } from './domain/library-index.js';
import { compdbPartsBackend } from './services/compdb-client.js';
setPartsBackend(compdbPartsBackend());

/* ---------- 引擎 → 视图 钩子 ---------- */
engine.setHooks({
  onLog: panels.log,
  onSignal: flashSignal,
  rerender: rerenderDevice,
});

/* ---------- 渲染层回调 ---------- */
hooks.onSelect = id => {
  uiState.selectedId = id;
  document.querySelectorAll('[data-device-id]').forEach(el => el.classList.toggle('selected', el.dataset.deviceId === id));
  panels.switchTab('props');
};
hooks.flash = panels.flash;
hooks.onDeleteEntity = id => {
  import('./ui/ops.js').then(ops => ops.removeEntity(id));
};

/* ---------- 数据变更 → 全量刷新 ---------- */
store.subscribe(({ label }) => {
  renderViewports();
  refreshMeta();
  panels.renderActiveTab();
  if (label) panels.log(`◆ ${label}`, 'sys');
});

function refreshMeta() {
  const ir = store.get();
  document.getElementById('stat-devices').textContent = ir.modules.hardware.devices.length + ir.modules.app.widgets.length;
  document.getElementById('stat-bindings').textContent = ir.modules.logic.bindings.length;
  document.getElementById('stat-viewports').textContent = ir.viewports.length;
  document.getElementById('btn-undo').disabled = !store.undoStack.length;
  document.getElementById('btn-redo').disabled = !store.redoStack.length;
}

/* ---------- 工具栏 ---------- */
function bindUI() {
  document.querySelectorAll('.tab-btn').forEach(b => b.addEventListener('click', () => panels.switchTab(b.dataset.tab)));

  document.getElementById('add-hw-vp').addEventListener('click', () => import('./ui/ops.js').then(o => o.addViewport('hardware')));
  document.getElementById('add-mobile-vp').addEventListener('click', () => import('./ui/ops.js').then(o => o.addViewport('mobile', 'ios')));
  document.getElementById('add-topo-vp').addEventListener('click', () => {
    if (store.get().viewports.some(v => v.type === 'topology')) { panels.flash('已有拓扑视口'); return; }
    import('./ui/ops.js').then(o => o.addViewport('topology'));
  });
  document.querySelectorAll('.layout-btn').forEach(b => b.addEventListener('click', () => setLayout(+b.dataset.layout)));

  document.getElementById('btn-demo').addEventListener('click', loadDemo);
  document.getElementById('btn-generate').addEventListener('click', () => panels.doGenerate('all'));
  document.getElementById('btn-simulate').addEventListener('click', toggleSim);
  document.getElementById('btn-undo').addEventListener('click', () => store.undo());
  document.getElementById('btn-redo').addEventListener('click', () => store.redo());
  document.getElementById('btn-clear').addEventListener('click', () => {
    if (!confirm('确定清空当前工程？（可导出存档后再清空）')) return;
    store.reset();
    document.getElementById('prd-input').value = '';
    panels.flash('已清空');
  });
  document.getElementById('add-binding').addEventListener('click', panels.openAddBinding);

  document.addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'z') {
      e.preventDefault();
      e.shiftKey ? store.redo() : store.undo();
    }
  });
}

function setLayout(n) {
  const grid = document.getElementById('viewport-grid');
  grid.className = 'viewport-grid layout-' + n;
  document.querySelectorAll('.layout-btn').forEach(b => b.classList.toggle('active', +b.dataset.layout === n));
}

function toggleSim() {
  const btn = document.getElementById('btn-simulate');
  if (engine.isRunning()) {
    engine.stopSim();
    btn.classList.remove('running');
    btn.querySelector('.ab-icon').textContent = '▶';
    btn.childNodes[1].textContent = ' 运行模拟';
    panels.setStatus('就绪', 'active');
    document.getElementById('sim-hint').classList.remove('live');
  } else {
    if (!store.get().modules.hardware.devices.length) { panels.flash('请先生成或添加设备', 'warn'); return; }
    engine.startSim();
    btn.classList.add('running');
    btn.querySelector('.ab-icon').textContent = '■';
    btn.childNodes[1].textContent = ' 停止模拟';
    panels.setStatus('仿真运行中', 'sim');
    const hint = document.getElementById('sim-hint');
    hint.classList.add('live');
    hint.textContent = '● 仿真中：点击硬件交互，观察联动';
  }
}

/* ---------- Demo：载入 PRD 并走真实生成管线 ---------- */
async function loadDemo() {
  document.getElementById('prd-input').value = SAMPLE_POWERBANK;
  await panels.doGenerate('all');
  setLayout(2);
}

/* ---------- 启动 ---------- */
async function boot() {
  renderLibrary();
  bindUI();
  panels.initPrdPanel();

  // 首屏即演示产品理念：PRD 已填入，直接用规则引擎生成完整充电宝原型
  document.getElementById('prd-input').value = SAMPLE_POWERBANK;
  try {
    await runGeneration({ prdText: SAMPLE_POWERBANK, providerId: 'rule' });
  } catch (e) { console.error('种子工程生成失败', e); }
  store.clearHistory(); // 种子工程不进入撤销历史
  setLayout(2);
  renderViewports();
  refreshMeta();
  panels.setStatus('就绪', 'active');
  panels.log('✓ 已从示例 PRD 生成充电宝原型 —— 打开「推理」页查看选型理由', 'sys');
  startClock();
}

function startClock() {
  const t = () => {
    const n = new Date();
    const p = x => String(x).padStart(2, '0');
    document.getElementById('status-time').textContent =
      `${n.getFullYear()}.${p(n.getMonth() + 1)}.${p(n.getDate())} ${p(n.getHours())}:${p(n.getMinutes())}:${p(n.getSeconds())}`;
  };
  t();
  setInterval(t, 1000);
}

document.addEventListener('DOMContentLoaded', boot);
