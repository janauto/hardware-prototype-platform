/* ============================================================
 * gen/providers/llm.js — LLM 生成器（tool-use 循环版）
 *
 * v2.1：单次 JSON 生成 → 工具循环（路线图 P1）。
 * 模型在生成过程中可调用：
 *   search_parts   在 compdb 真实元器件库检索（切面② parts 通道，可达时注入）
 *   validate_plan  对 plan 草稿跑与落库同源的校验，先自检再交卷
 * BOM 接地防幻觉：plan.architecture.bom 行引用的 compdb ident 必须出自
 * 本轮 search_parts 的返回，否则剥掉 compdb 字段降级为参考件。
 *
 * 支持两类端点：
 *   anthropic : Anthropic Messages API（Claude）
 *   openai    : 任何 OpenAI-compatible /chat/completions（含国内中转/本地 Ollama 等）
 *
 * 配置存 localStorage('protosim.llm')：{ vendor, apiKey, model, baseUrl }
 * （无 localStorage 环境如 node 测试，退化为模块内存配置）
 * ============================================================ */

import { CATALOG, PLATFORMS } from '../../domain/components.js';
import { ARCHITECTURES } from '../../domain/architectures.js';
import { validatePlan } from './registry.js';
import { getPartsBackend, searchParts } from '../../domain/library-index.js';

const CONFIG_KEY = 'protosim.llm';
const MAX_TOOL_ROUNDS = 8;

let memCfg = {}; // localStorage 不可用（无头测试）时的兜底
export function getLLMConfig() {
  try { return JSON.parse(localStorage.getItem(CONFIG_KEY)) || {}; } catch { return memCfg; }
}
export function setLLMConfig(cfg) {
  try { localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg)); } catch { memCfg = cfg; }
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
  "architecture": {"schemeId":"方案id或null","rationale":"选型理由","alternatives":[{"option":"备选","whyNot":"放弃原因"}],
    "bom":[{"id":"行id","name":"型号","role":"作用","vendor":"厂商","note":"说明",
            "compdb":{"ident":"检索返回的lcsc_id","mpn":"","package":"","stock":0,"price_q100":0}}] 可选},
  "hardware": [{"key":"battery1","type":"必须是组件目录中的type","props":{},"reqIds":["R1"],"rationale":"为什么需要它"}],
  "app": {"platform":"ios|android|miniapp","widgets":[{"key":"w1","type":"app_*","props":{},"reqIds":[],"rationale":""}]} 或 null,
  "bindings": [{"from":"key","event":"必须是源组件的events之一","to":"key","action":"必须是目标组件的actions之一","condition":"可选 如 >45","transform":"可选 如 {v}%","arg":"可选","rationale":""}],
  "trace": [{"stage":"requirements|architecture|hardware|app|logic","title":"","decision":"","reasons":["..."],"alternatives":[{"option":"","whyNot":""}],"confidence":0.8}]
}`;

export function buildPrompt(prdText, { hasParts = false } = {}) {
  const toolsDoc = hasParts ? `
## 工具使用（重要）
- 用 search_parts 在 61 万件真实元器件库检索（支持 MPN/关键词），把 architecture.bom
  输出为**接地行**：name 用真实 MPN、vendor 用真实厂商、compdb.ident 用检索返回的 lcsc_id。
  只允许引用 search_parts 返回过的器件；检索不到的行不要带 compdb 字段（保留参考型号即可）。
- 输出最终 JSON 前，先用 validate_plan 自检并修正错误。` : `
## 工具使用
- 输出最终 JSON 前，先用 validate_plan 自检并修正错误。`;

  return `你是硬件原型生成引擎。把 PRD 转换为一份 GenerationPlan JSON。

## 规则
1. hardware[].type 与 app.widgets[].type 只能取「组件目录」中列出的 type；binding 的 event/action 必须与目录中组件的 events/actions 匹配
2. 每个组件与每条关键决策都要给 rationale（为什么需要、为什么选它），可追溯到 requirements 的 id
3. 安全类需求（过温/过充/过放）必须转成带 condition 的保护性 binding
4. trace 记录你的推理链：识别了什么、选了什么方案、放弃了什么备选及原因
5. 最终回复只输出 JSON，不要 markdown 代码块，不要解释文字
${toolsDoc}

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

/* ---------- 工具定义与执行 ---------- */

/** 组件类型合法性检查（与最终校验同源，供 validate_plan 工具与出口校验复用） */
function checkPlan(plan) {
  const errors = validatePlan(plan);
  for (const h of plan?.hardware || []) {
    if (!CATALOG[h.type]) errors.push(`hardware key=${h.key} 使用了不存在的 type="${h.type}"`);
  }
  for (const w of plan?.app?.widgets || []) {
    if (!CATALOG[w.type]) errors.push(`widget key=${w.key} 使用了不存在的 type="${w.type}"`);
  }
  return errors;
}

const TOOL_DEFS = hasParts => [
  ...(hasParts ? [{
    name: 'search_parts',
    description: '在真实元器件库（61万件，含库存/价格）检索。query 支持 MPN、型号片段、中英文关键词（如 "IP5389"、"NTC 10K"、"Type-C"）。返回候选器件的 lcsc_id/mpn/厂商/封装/库存/百片单价。',
    schema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer' } }, required: ['query'] },
  }] : []),
  {
    name: 'validate_plan',
    description: '校验 GenerationPlan 草稿，返回 {errors:[...]}（空数组=通过）。与落库校验同源，输出最终 JSON 前必须先自检。',
    schema: { type: 'object', properties: { plan: { type: 'object' } }, required: ['plan'] },
  },
];

/** 执行器：seenIdents 收集本轮检索见过的器件号（BOM 接地防幻觉的依据） */
function makeToolExecutor(seenIdents) {
  return async function execTool(name, input) {
    if (name === 'search_parts') {
      try {
        const hits = await searchParts(input.query, { limit: Math.min(input.limit || 5, 10) });
        if (!Array.isArray(hits)) return { error: '器件库后端未注册' };
        return hits.map(h => {
          for (const id of [h.lcsc_id, h.mpn]) if (id) seenIdents.add(id);
          return {
            lcsc_id: h.lcsc_id, mpn: h.mpn, manufacturer: h.manufacturer,
            category: h.category, package: h.package, stock: h.stock,
            price_q100: h.price_q100, desc: (h.description || '').slice(0, 80),
          };
        });
      } catch (e) {
        return { error: `器件库不可达: ${e.message}（BOM 请保留参考型号，不要带 compdb 字段）` };
      }
    }
    if (name === 'validate_plan') {
      try { return { errors: checkPlan(input.plan) }; }
      catch (e) { return { errors: ['plan 无法解析: ' + e.message] }; }
    }
    return { error: `未知工具 ${name}` };
  };
}

/** BOM 接地防幻觉：compdb.ident 不在本轮检索结果里 → 剥掉 compdb 字段，降级为参考件 */
export function groundBom(plan, seenIdents) {
  const rows = plan?.architecture?.bom;
  if (!Array.isArray(rows)) return [];
  const stripped = [];
  for (const row of rows) {
    if (!row?.compdb) continue;
    const ok = row.compdb.ident && (seenIdents.has(row.compdb.ident) || seenIdents.has(row.compdb.mpn));
    if (ok) {
      row.compdb = { ...row.compdb, status: 'resolved', mode: 'llm' };
    } else {
      stripped.push(row.id || row.name);
      delete row.compdb;
    }
  }
  return stripped;
}

/* ---------- API 调用（工具循环） ---------- */

async function anthropicLoop(cfg, prompt, tools, execTool, onStatus) {
  const url = (cfg.baseUrl || 'https://api.anthropic.com') + '/v1/messages';
  const messages = [{ role: 'user', content: prompt }];
  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const resp = await fetch(url, {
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
        messages,
        ...(tools.length ? { tools: tools.map(t => ({ name: t.name, description: t.description, input_schema: t.schema })) } : {}),
      }),
    });
    if (!resp.ok) throw new Error(`Anthropic API ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
    const data = await resp.json();
    const toolUses = (data.content || []).filter(c => c.type === 'tool_use');
    if (data.stop_reason !== 'tool_use' || !toolUses.length) {
      return data.content.map(c => c.text || '').join('');
    }
    messages.push({ role: 'assistant', content: data.content });
    const results = [];
    for (const tu of toolUses) {
      onStatus(`工具 ${tu.name}(${JSON.stringify(tu.input).slice(0, 60)})…`);
      const out = await execTool(tu.name, tu.input);
      results.push({ type: 'tool_result', tool_use_id: tu.id, content: JSON.stringify(out) });
    }
    messages.push({ role: 'user', content: results });
  }
  throw new Error(`工具循环超过 ${MAX_TOOL_ROUNDS} 轮未收敛`);
}

async function openaiLoop(cfg, prompt, tools, execTool, onStatus) {
  const url = (cfg.baseUrl || 'https://api.openai.com') + '/v1/chat/completions';
  const messages = [{ role: 'user', content: prompt }];
  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({
        model: cfg.model || 'gpt-4o',
        messages,
        // 有工具时不能强制 json_object（中间轮返回的是 tool_calls），靠 parseJSON 容错
        ...(tools.length
          ? { tools: tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } })) }
          : { response_format: { type: 'json_object' } }),
      }),
    });
    if (!resp.ok) throw new Error(`API ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
    const data = await resp.json();
    const msg = data.choices[0].message;
    if (!msg.tool_calls?.length) return msg.content || '';
    messages.push(msg);
    for (const tc of msg.tool_calls) {
      onStatus(`工具 ${tc.function.name}…`);
      let input = {};
      try { input = JSON.parse(tc.function.arguments || '{}'); } catch { /* 传空对象，让工具报错回喂 */ }
      const out = await execTool(tc.function.name, input);
      messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(out) });
    }
  }
  throw new Error(`工具循环超过 ${MAX_TOOL_ROUNDS} 轮未收敛`);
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
    const loop = cfg.vendor === 'openai' ? openaiLoop : anthropicLoop;

    const hasParts = !!getPartsBackend();
    const tools = TOOL_DEFS(hasParts);
    const seenIdents = new Set();
    const execTool = makeToolExecutor(seenIdents);

    let prompt = buildPrompt(prdText, { hasParts });
    let lastErrors = [];
    // 校验-回喂重试环：生成 → checkPlan → 失败则把错误清单回喂给模型修复
    for (let attempt = 1; attempt <= 2; attempt++) {
      onStatus(`调用 ${cfg.model || (cfg.vendor === 'openai' ? 'OpenAI 模型' : 'Claude')}（第 ${attempt} 次）…`);
      const text = await loop(cfg, prompt, tools, execTool, onStatus);
      let plan;
      try {
        plan = parseJSON(text);
      } catch (e) {
        lastErrors = ['JSON 解析失败: ' + e.message];
        prompt = buildPrompt(prdText, { hasParts }) + `\n\n## 上次输出无法解析\n${text.slice(0, 1000)}\n错误：${e.message}\n请重新只输出合法 JSON。`;
        continue;
      }
      const errors = checkPlan(plan);
      if (!errors.length) {
        plan.trace = plan.trace || [];
        const stripped = groundBom(plan, seenIdents);
        if (stripped.length) {
          plan.trace.push({
            stage: 'architecture', title: 'BOM 接地校验',
            decision: `${stripped.length} 行引用了未经检索的器件号，已降级为参考件: ${stripped.join(', ')}`,
            reasons: ['防幻觉规则：compdb 字段只认本轮 search_parts 返回过的 ident'],
            alternatives: [], confidence: 1,
          });
        }
        return plan;
      }
      lastErrors = errors;
      prompt = buildPrompt(prdText, { hasParts }) + `\n\n## 上次输出的 JSON 有以下错误，请修复后重新输出完整 JSON\n- ${errors.join('\n- ')}`;
    }
    throw new Error('LLM 输出两次均未通过校验: ' + lastErrors.join('; '));
  },
};
