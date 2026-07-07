/* ============================================================
 * ui/panels.js — 右侧面板：属性 / 联动 / PRD / 推理 / 导出
 *
 * 「推理」页：推理链步骤 + 按模块重新生成 + 生成器切换/配置
 * 「导出」页：每个模块独立导出 JSON + 整工程存档/回载
 * ============================================================ */

import { store } from '../core/store.js';
import { findEntity, allEntities } from '../core/ir.js';
import { getDef, esc } from '../domain/components.js';
import { mapDeviceToRealChip, getChipSpec, getComponentSpec } from '../domain/chips.js';
import { runGeneration } from '../gen/pipeline.js';
import { listProviders, getProvider } from '../gen/providers/registry.js';
import { getLLMConfig, setLLMConfig } from '../gen/providers/llm.js';
import { EXPORTERS, download } from '../modules/exporters.js';
import { SAMPLES } from '../domain/samples.js';
import { uiState, hooks } from './render.js';
import { updateProp, removeEntity, toggleLock, addBindingOp, removeBinding, toggleBindingLock } from './ops.js';

let currentTab = 'props';

/* ---------- 状态条 / 日志 ---------- */
const logBuf = [];
export function log(msg, type = 'event') {
  logBuf.push({ msg, type });
  if (logBuf.length > 30) logBuf.shift();
  const el = document.getElementById('event-log');
  el.innerHTML = logBuf.slice(-2).map(l => `<span class="log-line log-${l.type}">${esc(l.msg)}</span>`).join('');
}
export function flash(msg, type) {
  log((type === 'warn' ? '⚠ ' : '✓ ') + msg, type === 'warn' ? 'sys' : 'action');
}
export function setStatus(text, dot = 'active') {
  document.getElementById('status-text').textContent = text;
  document.getElementById('status-dot').className = 'status-indicator ' + dot;
}

/* ---------- 页签 ---------- */
export function switchTab(name) {
  currentTab = name;
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab-content').forEach(c => c.classList.toggle('hidden', c.id !== 'tab-' + name));
  renderActiveTab();
}

export function renderActiveTab() {
  if (currentTab === 'props') renderProps();
  else if (currentTab === 'bindings') renderBindings();
  else if (currentTab === 'trace') renderTrace();
  else if (currentTab === 'export') renderExport();
}

/* ============================================================
 * 属性面板 —— 原子化修改入口（含来源理由 / 锁定）
 * ============================================================ */
export function renderProps() {
  const el = document.getElementById('props-content');
  const ir = store.get();
  const e = uiState.selectedId ? findEntity(ir, uiState.selectedId) : null;
  if (!e) {
    el.innerHTML = `<div class="empty-hint"><div class="empty-icon">⌖</div><div>选择一个设备查看属性</div></div>`;
    return;
  }
  const def = getDef(e.type);
  const vp = ir.viewports.find(v => v.id === e.vpId);
  const state = store.stateOf(e.id, def.defaultState);

  const propRows = Object.entries(e.props).map(([k, v]) =>
    `<div class="prop-row"><div class="prop-label">${esc(k)}</div><input class="prop-input" value="${esc(v)}" data-prop="${esc(k)}"></div>`).join('');
  const evs = (def.events || []).map(x => `<span class="chip ev">${x}</span>`).join('') || '<span class="chip">无</span>';
  const acs = Object.keys(def.actions || {}).map(a => `<span class="chip ac">${a}</span>`).join('') || '<span class="chip">无</span>';

  // 生成来源（可追溯性）
  let originHtml = '';
  if (e.origin) {
    const reqs = (e.origin.reqIds || []).map(rid => {
      const r = ir.requirements.find(x => x.id === rid);
      return r ? `<div class="origin-req">▸ ${rid}: ${esc(r.text.slice(0, 40))}${r.text.length > 40 ? '…' : ''}</div>` : '';
    }).join('');
    originHtml = `<div class="prop-divider"></div>
      <div class="prop-label" style="color:var(--accent-cyan)">◈ 生成来源</div>
      <div class="origin-box">
        <div class="origin-by">${e.origin.by === 'user' ? '👤 手工添加' : '🤖 ' + esc(e.origin.by)}</div>
        ${e.origin.rationale ? `<div class="origin-why">${esc(e.origin.rationale)}</div>` : ''}
        ${reqs}
      </div>`;
  }

  // 真实芯片映射
  const realMap = mapDeviceToRealChip(e.type);
  let realHtml = '';
  if (realMap && realMap.chip !== 'Generic') {
    const rows = Object.entries(realMap).map(([k, v]) => `<div class="rc-row"><span class="rc-k">${esc(k)}</span><span class="rc-v">${esc(v)}</span></div>`).join('');
    const spec = realMap.chip && getChipSpec(realMap.chip);
    const ds = spec ? spec.datasheet : (realMap.sensor && getComponentSpec(realMap.sensor)?.datasheet) || (realMap.ic && getComponentSpec(realMap.ic)?.datasheet);
    realHtml = `<div class="prop-divider"></div>
      <div class="prop-label" style="color:var(--accent-purple)">▣ 真实硬件映射</div>
      <div class="real-chip">${rows}${ds ? `<div class="rc-row"><span class="rc-k">datasheet</span><span class="rc-v" style="font-size:9px">${esc(ds)}</span></div>` : ''}</div>`;
  }

  el.innerHTML = `<div class="prop-section">
      <div class="prop-row"><div class="prop-label">设备</div><div class="prop-value-lg">${def.icon} ${esc(def.name)}</div></div>
      <div class="prop-row"><div class="prop-label">所在视口</div><div>${vp ? esc(vp.title) : '-'}</div></div>
      <div class="prop-row"><div class="prop-label">锁定</div>
        <button class="mini-btn ${e.locked ? 'locked-on' : ''}" data-toggle-lock>${e.locked ? '🔒 已锁定（重新生成时保留）' : '🔓 未锁定'}</button>
      </div>
      <div class="prop-divider"></div>
      ${propRows}
      ${originHtml}
      ${realHtml}
      <div class="prop-divider"></div>
      <div class="prop-row"><div class="prop-label">可发出事件</div><div>${evs}</div></div>
      <div class="prop-row"><div class="prop-label">可接收动作</div><div>${acs}</div></div>
      <div class="prop-row"><div class="prop-label">实时状态</div><div class="prop-state-json" style="font-size:11px;color:var(--text-muted)">${esc(JSON.stringify(state, (k, v) => k.startsWith('_') ? undefined : v))}</div></div>
      <div class="prop-divider"></div>
      <button class="danger-btn" data-del-device>删除此设备</button>
    </div>`;

  el.querySelectorAll('[data-prop]').forEach(inp => inp.addEventListener('change', () => {
    updateProp(e.id, inp.dataset.prop, inp.value);
  }));
  el.querySelector('[data-toggle-lock]').addEventListener('click', () => toggleLock(e.id));
  el.querySelector('[data-del-device]').addEventListener('click', () => { removeEntity(e.id); uiState.selectedId = null; });
}

/* ============================================================
 * 联动面板
 * ============================================================ */
export function renderBindings() {
  const el = document.getElementById('bindings-content');
  const ir = store.get();
  const bindings = ir.modules.logic.bindings;
  if (!bindings.length) {
    el.innerHTML = `<div class="binding-empty">暂无联动规则<br><span style="font-size:10px">点「＋新增」或解析 PRD 自动生成</span></div>`;
    return;
  }
  const nameOf = id => {
    const x = findEntity(ir, id);
    return x ? (x.props.label || x.props.title || getDef(x.type).name) : '?';
  };
  el.innerHTML = bindings.map(b => `
      <div class="binding-item ${b.locked ? 'locked' : ''}">
        <div class="binding-flow">
          <span class="binding-dev">${esc(nameOf(b.from))}</span>
          <span class="binding-ev">·${esc(b.event)}</span>
          ${b.condition ? `<span class="binding-cond">[${esc(b.condition)}]</span>` : ''}
          <span class="binding-arrow">→</span>
          <span class="binding-dev">${esc(nameOf(b.to))}</span>
          <span class="binding-ac">·${esc(b.action)}</span>
          <button class="binding-lock" data-lock="${b.id}" title="锁定后重新生成时保留">${b.locked ? '🔒' : '🔓'}</button>
          <button class="binding-del" data-del="${b.id}">✕</button>
        </div>
        ${b.transform ? `<div class="binding-meta" style="font-size:10px;color:var(--text-muted)">变换: ${esc(b.transform)}</div>` : ''}
        ${b.origin?.rationale ? `<div class="binding-meta" style="font-size:10px;color:var(--accent-cyan)">◈ ${esc(b.origin.rationale)}</div>` : ''}
      </div>`).join('');
  el.querySelectorAll('[data-del]').forEach(x => x.addEventListener('click', () => removeBinding(x.dataset.del)));
  el.querySelectorAll('[data-lock]').forEach(x => x.addEventListener('click', () => toggleBindingLock(x.dataset.lock)));
}

export function openAddBinding() {
  const ir = store.get();
  const all = allEntities(ir);
  if (!all.length) { flash('请先添加设备', 'warn'); return; }
  const devOpts = all.map(d => `<option value="${d.id}">${esc(d.props.label || d.props.title || getDef(d.type).name)}</option>`).join('');
  const el = document.getElementById('bindings-content');
  const form = document.createElement('div');
  form.className = 'binding-item';
  form.innerHTML = `
    <div class="prop-label" style="margin-bottom:6px">新建联动</div>
    <div class="binding-meta"><span style="width:34px">源</span><select id="nb-from">${devOpts}</select><select id="nb-event" style="max-width:90px"></select></div>
    <div class="binding-meta" style="margin-top:6px"><span style="width:34px">目标</span><select id="nb-to">${devOpts}</select><select id="nb-action" style="max-width:90px"></select></div>
    <div class="binding-meta" style="margin-top:6px"><span style="width:34px">条件</span><input id="nb-condition" class="prop-input" style="font-size:10px;padding:4px 6px" placeholder="可选: >45  <20  ==1"></div>
    <div class="binding-meta" style="margin-top:6px"><span style="width:34px">变换</span><input id="nb-transform" class="prop-input" style="font-size:10px;padding:4px 6px" placeholder="可选: {v}  *2  >30?高:低"></div>
    <div class="binding-meta" style="margin-top:8px"><button class="mini-btn" id="nb-ok" style="flex:1">确定</button><button class="mini-btn" id="nb-cancel">取消</button></div>`;
  el.prepend(form);
  const $ = s => form.querySelector(s);
  const fillEvents = () => {
    const d = findEntity(store.get(), $('#nb-from').value);
    $('#nb-event').innerHTML = (getDef(d.type).events || []).map(x => `<option>${x}</option>`).join('') || '<option value="">(无)</option>';
  };
  const fillActions = () => {
    const d = findEntity(store.get(), $('#nb-to').value);
    $('#nb-action').innerHTML = Object.keys(getDef(d.type).actions || {}).map(a => `<option>${a}</option>`).join('') || '<option value="">(无)</option>';
  };
  $('#nb-from').addEventListener('change', fillEvents);
  $('#nb-to').addEventListener('change', fillActions);
  fillEvents(); fillActions();
  $('#nb-ok').addEventListener('click', () => {
    if (!$('#nb-event').value || !$('#nb-action').value) { flash('该设备无可用事件/动作', 'warn'); return; }
    addBindingOp({
      from: $('#nb-from').value, event: $('#nb-event').value,
      to: $('#nb-to').value, action: $('#nb-action').value,
      condition: $('#nb-condition').value, transform: $('#nb-transform').value,
    });
  });
  $('#nb-cancel').addEventListener('click', renderBindings);
}

/* ============================================================
 * 生成（PRD → 原型）
 * ============================================================ */
export async function doGenerate(scope = 'all') {
  const text = document.getElementById('prd-input').value.trim();
  if (!text) { switchTab('prd'); flash('请先输入 PRD', 'warn'); return; }
  const provider = getProvider(uiState.provider);
  if (!provider) { flash('生成器不可用', 'warn'); return; }
  if (provider.needsConfig && provider.isConfigured && !provider.isConfigured()) {
    switchTab('trace');
    flash('请先配置 LLM API（推理页 → ⚙ 配置模型），或切回规则引擎', 'warn');
    return;
  }
  setStatus('生成中…', 'sim');
  log(`⚡ ${scope === 'all' ? '一键生成' : '重新生成 ' + scope}（${provider.name}）…`, 'sys');
  try {
    const plan = await runGeneration({
      prdText: text, providerId: uiState.provider, scope,
      onStatus: msg => setStatus(msg, 'sim'),
    });
    setStatus('就绪', 'active');
    const ir = store.get();
    flash(`生成完成：${ir.modules.hardware.devices.length} 硬件 / ${ir.modules.app.widgets.length} App控件 / ${ir.modules.logic.bindings.length} 联动`);
    switchTab('trace');
    return plan;
  } catch (err) {
    setStatus('生成失败', 'warn');
    flash('生成失败: ' + err.message, 'warn');
    console.error(err);
  }
}

/* ============================================================
 * 推理面板 —— 推理链 + 重新生成 + 生成器配置
 * ============================================================ */
const STAGE_LABEL = { requirements: '需求', architecture: '架构', hardware: '硬件', app: 'App', logic: '联动', firmware: '固件' };

export function renderTrace() {
  const el = document.getElementById('trace-content');
  const ir = store.get();
  const cfg = getLLMConfig();

  const providerOpts = listProviders().map(p =>
    `<label class="provider-opt ${uiState.provider === p.id ? 'active' : ''}">
       <input type="radio" name="provider" value="${p.id}" ${uiState.provider === p.id ? 'checked' : ''}> ${p.name}
     </label>`).join('');

  const regenBar = `
    <div class="regen-bar">
      <span class="prop-label">重新生成</span>
      <button class="mini-btn" data-regen="all">全部</button>
      <button class="mini-btn" data-regen="hardware">硬件</button>
      <button class="mini-btn" data-regen="app">App</button>
      <button class="mini-btn" data-regen="logic">联动</button>
    </div>
    <div class="regen-hint">🔒 锁定的实体/联动在重新生成时保留</div>`;

  const steps = ir.trace.length ? [...ir.trace].reverse().map(t => `
    <div class="trace-step">
      <div class="trace-head">
        <span class="trace-stage stage-${t.stage}">${STAGE_LABEL[t.stage] || t.stage}</span>
        <span class="trace-title">${esc(t.title)}</span>
        ${t.confidence != null ? `<span class="trace-conf" title="置信度">${Math.round(t.confidence * 100)}%</span>` : ''}
      </div>
      <div class="trace-decision">${esc(t.decision)}</div>
      ${(t.reasons || []).length ? `<div class="trace-reasons">${t.reasons.map(r => `<div class="trace-reason">· ${esc(r)}</div>`).join('')}</div>` : ''}
      ${(t.alternatives || []).length ? `<div class="trace-alts">${t.alternatives.map(a => `<div class="trace-alt">✕ 备选「${esc(a.option)}」— ${esc(a.whyNot || '')}</div>`).join('')}</div>` : ''}
      <div class="trace-meta">${esc(t.providerId)} · ${new Date(t.ts).toLocaleTimeString()}</div>
    </div>`).join('') : `<div class="empty-hint"><div class="empty-icon">◈</div><div>暂无推理记录<br><span style="font-size:10px">在 PRD 页点「一键生成」后，这里展示每步决策的理由与被放弃的备选</span></div></div>`;

  el.innerHTML = `
    <div class="provider-box">
      <div class="prop-label">生成引擎</div>
      ${providerOpts}
      <button class="mini-btn" id="llm-config-btn">⚙ 配置模型${cfg.apiKey ? '（已配置 ' + (cfg.vendor || 'anthropic') + '）' : ''}</button>
      <div id="llm-config-form" class="llm-form hidden">
        <div class="binding-meta"><span style="width:52px">端点</span>
          <select id="llm-vendor">
            <option value="anthropic" ${cfg.vendor !== 'openai' ? 'selected' : ''}>Anthropic (Claude)</option>
            <option value="openai" ${cfg.vendor === 'openai' ? 'selected' : ''}>OpenAI 兼容</option>
          </select></div>
        <div class="binding-meta" style="margin-top:4px"><span style="width:52px">API Key</span><input id="llm-key" class="prop-input" type="password" value="${esc(cfg.apiKey || '')}" placeholder="sk-..."></div>
        <div class="binding-meta" style="margin-top:4px"><span style="width:52px">模型</span><input id="llm-model" class="prop-input" value="${esc(cfg.model || '')}" placeholder="claude-sonnet-5 / gpt-4o"></div>
        <div class="binding-meta" style="margin-top:4px"><span style="width:52px">Base URL</span><input id="llm-base" class="prop-input" value="${esc(cfg.baseUrl || '')}" placeholder="留空用官方端点"></div>
        <div class="binding-meta" style="margin-top:6px"><button class="mini-btn" id="llm-save" style="flex:1">保存</button></div>
        <div class="regen-hint">Key 仅存本机 localStorage；本地代理/Ollama 填 Base URL</div>
      </div>
    </div>
    ${regenBar}
    <div class="trace-list">${steps}</div>`;

  el.querySelectorAll('input[name="provider"]').forEach(r => r.addEventListener('change', () => {
    uiState.provider = r.value;
    localStorage.setItem('protosim.provider', r.value);
    renderTrace();
  }));
  el.querySelectorAll('[data-regen]').forEach(b => b.addEventListener('click', () => doGenerate(b.dataset.regen)));
  el.querySelector('#llm-config-btn').addEventListener('click', () => el.querySelector('#llm-config-form').classList.toggle('hidden'));
  el.querySelector('#llm-save').addEventListener('click', () => {
    setLLMConfig({
      vendor: el.querySelector('#llm-vendor').value,
      apiKey: el.querySelector('#llm-key').value.trim(),
      model: el.querySelector('#llm-model').value.trim(),
      baseUrl: el.querySelector('#llm-base').value.trim(),
    });
    flash('LLM 配置已保存（仅存本机）');
    renderTrace();
  });
}

/* ============================================================
 * 导出面板 —— 各模块独立 JSON + 整工程存档
 * ============================================================ */
export function renderExport() {
  const el = document.getElementById('export-content');
  const ir = store.get();
  const counts = {
    hardware: ir.modules.hardware.devices.length,
    app: ir.modules.app.widgets.length,
    logic: ir.modules.logic.bindings.length,
    architecture: ir.modules.architecture.bom.length,
    requirements: ir.requirements.length,
    trace: ir.trace.length,
  };
  const cards = Object.entries(EXPORTERS).map(([id, ex]) => `
    <div class="export-card">
      <div class="export-info">
        <div class="export-name">${ex.name}${counts[id] != null ? ` <span class="export-count">${counts[id]}</span>` : ''}</div>
        <div class="export-desc">${ex.desc}</div>
      </div>
      <button class="mini-btn" data-preview="${id}">预览</button>
      <button class="mini-btn" data-download="${id}">↓ JSON</button>
    </div>`).join('');

  // compdb 实料化区块（切面：元器件库对接，服务端为 comp mcp serve --transport http）
  const mz = ir.modules.architecture.compdb;
  const lvColor = { green: 'var(--accent-green, #10b981)', yellow: '#f59e0b', red: '#ef4444' };
  const mzStatus = mz?.summary
    ? `<div class="regen-hint">上次实料化：校验 <b style="color:${lvColor[mz.summary.verifyLevel] || 'inherit'}">${esc(mz.summary.verifyLevel || '-')}</b>
       · 单套 ¥${mz.summary.totalPerUnit ?? '-'} @${mz.summary.qty} · ${new Date(mz.summary.at).toLocaleTimeString()}</div>`
    : `<div class="regen-hint">把参考 BOM 落到 61 万件真实库：锚定/选型 + 红黄绿校验 + 报价 + 供应链风险。<br>需先启动：<code>comp mcp serve --transport http</code></div>`;
  const compdbBox = `
    <div class="export-card" id="compdb-box">
      <div class="export-info">
        <div class="export-name">⛓ BOM 实料化（compdb）</div>
        <div class="binding-meta" style="margin-top:4px"><span style="width:44px">Server</span>
          <input id="compdb-url" class="prop-input" style="font-size:10px;padding:4px 6px" value="${esc(localStorage.getItem('protosim.compdb.url') || 'http://127.0.0.1:8420/mcp')}"></div>
        ${mzStatus}
      </div>
      <button class="mini-btn" id="compdb-run">实料化</button>
    </div>`;

  el.innerHTML = `
    ${compdbBox}
    <div class="export-list">${cards}</div>
    <div class="export-card import-card">
      <div class="export-info">
        <div class="export-name">导入工程存档</div>
        <div class="export-desc">载入 .protosim.json 完整恢复工程</div>
      </div>
      <label class="mini-btn" style="cursor:pointer">选择文件<input type="file" id="import-file" accept=".json" style="display:none"></label>
    </div>
    <pre class="code-viewer" id="export-preview">// 点「预览」查看模块 JSON</pre>`;

  el.querySelectorAll('[data-download]').forEach(b => b.addEventListener('click', () => {
    try {
      const { filename, data } = EXPORTERS[b.dataset.download].build(store.get());
      download(filename, data);
      flash(`已导出 ${filename}`);
    } catch (err) { flash('导出失败: ' + err.message, 'warn'); }
  }));
  el.querySelectorAll('[data-preview]').forEach(b => b.addEventListener('click', () => {
    try {
      const { data } = EXPORTERS[b.dataset.preview].build(store.get());
      const pre = el.querySelector('#export-preview');
      if (b.dataset.preview === 'firmware') {
        pre.textContent = Object.entries(data.files).map(([f, c]) => `/* ===== ${f} ===== */\n${c}`).join('\n\n')
          + '\n\n/* ===== 报告 ===== */\n' + JSON.stringify(data.report, null, 2);
      } else {
        pre.textContent = JSON.stringify(data, null, 2);
      }
    } catch (err) { flash('预览失败: ' + err.message, 'warn'); }
  }));
  el.querySelector('#compdb-url').addEventListener('change', ev => {
    localStorage.setItem('protosim.compdb.url', ev.target.value.trim());
  });
  el.querySelector('#compdb-run').addEventListener('click', async ev => {
    const btn = ev.currentTarget;
    const url = el.querySelector('#compdb-url').value.trim();
    localStorage.setItem('protosim.compdb.url', url);
    btn.disabled = true;
    setStatus('实料化中…', 'sim');
    try {
      const { CompdbClient } = await import('../services/compdb-client.js');
      const { materializeBom, applyMaterialization } = await import('../services/compdb-materialize.js');
      const client = new CompdbClient(url);
      const result = await materializeBom({ ir: store.get(), client, onStatus: m => setStatus(m, 'sim') });
      applyMaterialization(store, result);
      setStatus('就绪', 'active');
      flash(`实料化完成：${result.resolved} 行真实器件${result.unresolved ? `，${result.unresolved} 行保留参考件` : ''}；校验 ${result.summary.verifyLevel || '-'}，单套 ¥${result.summary.totalPerUnit ?? '-'} —— 推理页有逐项理由`);
    } catch (err) {
      setStatus('实料化失败', 'warn');
      flash(`实料化失败: ${err.message}`, 'warn');
      console.error(err);
    } finally {
      btn.disabled = false;
    }
  });
  el.querySelector('#import-file').addEventListener('change', ev => {
    const file = ev.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        store.load(JSON.parse(reader.result));
        document.getElementById('prd-input').value = store.get().source.prd.text || '';
        flash(`已导入工程「${store.get().meta.name}」`);
      } catch (err) { flash('导入失败: ' + err.message, 'warn'); }
    };
    reader.readAsText(file);
  });
}

/* ============================================================
 * PRD 面板初始化（示例选择）
 * ============================================================ */
export function initPrdPanel() {
  const sampleBar = document.getElementById('sample-bar');
  sampleBar.innerHTML = SAMPLES.map(s => `<button class="mini-btn" data-sample="${s.id}">${s.name}</button>`).join('');
  sampleBar.querySelectorAll('[data-sample]').forEach(b => b.addEventListener('click', () => {
    const s = SAMPLES.find(x => x.id === b.dataset.sample);
    document.getElementById('prd-input').value = s.prd;
    flash(`已载入示例「${s.name}」，点「⚡ 一键生成」`);
  }));
}
