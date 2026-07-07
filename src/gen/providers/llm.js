/* ============================================================
 * gen/providers/llm.js — LLM 生成器（接入模型即可工作）
 *
 * harness 已完备：prompt 组装、目录注入、JSON 解析、plan 校验、
 * 失败带错误回喂重试 —— 只要在设置面板填入 API Key 即可启用。
 *
 * 支持两类端点：
 *   anthropic : Anthropic Messages API（Claude）
 *   openai    : 任何 OpenAI-compatible /chat/completions（含国内中转/本地 Ollama 等）
 *
 * 配置存 localStorage('protosim.llm')：{ vendor, apiKey, model, baseUrl }
 * ============================================================ */

import { CATALOG, PLATFORMS } from '../../domain/components.js';
import { ARCHITECTURES } from '../../domain/architectures.js';
import { validatePlan } from './registry.js';

const CONFIG_KEY = 'protosim.llm';

export function getLLMConfig() {
  try { return JSON.parse(localStorage.getItem(CONFIG_KEY)) || {}; } catch { return {}; }
}
export function setLLMConfig(cfg) {
  localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
}

/* ---------- prompt 组装 ---------- */

/** 组件目录摘要：LLM 只能引用这里列出的 type（约束生成空间，杜绝幻觉组件） */
function catalogSummary() {
  const rows = Object.entries(CATALOG).map(([type, d]) => ({
    type,
    kind: d.kind,
    name: d.name,
    desc: d.meta?.desc || '',
    events: d.events || [],
    actions: Object.keys(d.actions || {}),
    defaultProps: d.defaultProps,
  }));
  return JSON.stringify(rows, null, 1);
}

function architectureSummary() {
  return JSON.stringify(Object.entries(ARCHITECTURES).map(([id, a]) => ({
    id, name: a.name, capacity: a.capacity, power: a.power,
    mainChips: a.bom.slice(0, 3).map(b => `${b.name}(${b.role})`),
  })), null, 1);
}

const PLAN_SCHEMA_DOC = `{
  "projectName": "string",
  "requirements": [{"id":"R1","text":"原文条目","kind":"hardware|host|interaction|constraint|other"}],
  "architecture": {"schemeId":"方案id或null","rationale":"选型理由","alternatives":[{"option":"备选","whyNot":"放弃原因"}]},
  "hardware": [{"key":"battery1","type":"必须是组件目录中的type","props":{},"reqIds":["R1"],"rationale":"为什么需要它"}],
  "app": {"platform":"ios|android|miniapp","widgets":[{"key":"w1","type":"app_*","props":{},"reqIds":[],"rationale":""}]} 或 null,
  "bindings": [{"from":"key","event":"必须是源组件的events之一","to":"key","action":"必须是目标组件的actions之一","condition":"可选 如 >45","transform":"可选 如 {v}%","arg":"可选","rationale":""}],
  "trace": [{"stage":"requirements|architecture|hardware|app|logic","title":"","decision":"","reasons":["..."],"alternatives":[{"option":"","whyNot":""}],"confidence":0.8}]
}`;

export function buildPrompt(prdText) {
  return `你是硬件原型生成引擎。把 PRD 转换为一份 GenerationPlan JSON。

## 规则
1. hardware[].type 与 app.widgets[].type 只能取「组件目录」中列出的 type；binding 的 event/action 必须与目录中组件的 events/actions 匹配
2. 每个组件与每条关键决策都要给 rationale（为什么需要、为什么选它），可追溯到 requirements 的 id
3. 安全类需求（过温/过充/过放）必须转成带 condition 的保护性 binding
4. trace 记录你的推理链：识别了什么、选了什么方案、放弃了什么备选及原因
5. 只输出 JSON，不要 markdown 代码块，不要解释文字

## 组件目录
${catalogSummary()}

## 可选架构方案
${architectureSummary()}

## 上位机平台
${Object.keys(PLATFORMS).join(' | ')}

## GenerationPlan Schema
${PLAN_SCHEMA_DOC}

## PRD
${prdText}`;
}

/* ---------- API 调用 ---------- */

async function callAnthropic(cfg, prompt) {
  const resp = await fetch((cfg.baseUrl || 'https://api.anthropic.com') + '/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': cfg.apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: cfg.model || 'claude-sonnet-5',
      max_tokens: 8192,
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  if (!resp.ok) throw new Error(`Anthropic API ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
  const data = await resp.json();
  return data.content.map(c => c.text || '').join('');
}

async function callOpenAI(cfg, prompt) {
  const resp = await fetch((cfg.baseUrl || 'https://api.openai.com') + '/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
    body: JSON.stringify({
      model: cfg.model || 'gpt-4o',
      messages: [{ role: 'user', content: prompt }],
      response_format: { type: 'json_object' },
    }),
  });
  if (!resp.ok) throw new Error(`API ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
  const data = await resp.json();
  return data.choices[0].message.content;
}

function parseJSON(text) {
  // 容错：剥掉可能的 ```json 围栏，截取首尾大括号
  const cleaned = text.replace(/```json|```/g, '').trim();
  const start = cleaned.indexOf('{'), end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('响应中没有 JSON 对象');
  return JSON.parse(cleaned.slice(start, end + 1));
}

/* ---------- Provider 实现 ---------- */

export const llmProvider = {
  id: 'llm',
  name: '大模型生成器（需配置 API）',
  needsConfig: true,

  isConfigured() {
    const cfg = getLLMConfig();
    return !!cfg.apiKey;
  },

  async generate({ prdText, onStatus = () => {} }) {
    const cfg = getLLMConfig();
    if (!cfg.apiKey) throw new Error('未配置 LLM API Key —— 在「推理」面板点击「⚙ 配置模型」');
    const call = cfg.vendor === 'openai' ? callOpenAI : callAnthropic;

    let prompt = buildPrompt(prdText);
    let lastErrors = [];
    // 校验-回喂重试环：生成 → validatePlan → 失败则把错误清单回喂给模型修复
    for (let attempt = 1; attempt <= 2; attempt++) {
      onStatus(`调用 ${cfg.vendor === 'openai' ? cfg.model || 'OpenAI 模型' : cfg.model || 'Claude'}（第 ${attempt} 次）…`);
      const text = await call(cfg, prompt);
      let plan;
      try {
        plan = parseJSON(text);
      } catch (e) {
        lastErrors = ['JSON 解析失败: ' + e.message];
        prompt = buildPrompt(prdText) + `\n\n## 上次输出无法解析\n${text.slice(0, 1000)}\n错误：${e.message}\n请重新只输出合法 JSON。`;
        continue;
      }
      const errors = validatePlan(plan);
      // 组件类型合法性检查（杜绝幻觉组件）
      for (const h of plan.hardware || []) {
        if (!CATALOG[h.type]) errors.push(`hardware key=${h.key} 使用了不存在的 type="${h.type}"`);
      }
      for (const w of plan.app?.widgets || []) {
        if (!CATALOG[w.type]) errors.push(`widget key=${w.key} 使用了不存在的 type="${w.type}"`);
      }
      if (!errors.length) {
        plan.trace = plan.trace || [];
        return plan;
      }
      lastErrors = errors;
      prompt = buildPrompt(prdText) + `\n\n## 上次输出的 JSON 有以下错误，请修复后重新输出完整 JSON\n- ${errors.join('\n- ')}`;
    }
    throw new Error('LLM 输出两次均未通过校验: ' + lastErrors.join('; '));
  },
};
