/* 无头测试：LLM tool-use 循环（mock fetch + mock parts backend，离线） */
import { fileURLToPath } from 'node:url';
const BASE = fileURLToPath(new URL('../src', import.meta.url));
const { store } = await import(BASE + '/core/store.js');
const { registerProvider } = await import(BASE + '/gen/providers/registry.js');
const { runGeneration } = await import(BASE + '/gen/pipeline.js');
const { setPartsBackend } = await import(BASE + '/domain/library-index.js');
const { llmProvider, setLLMConfig, groundBom, buildPrompt } = await import(BASE + '/gen/providers/llm.js');
const { validateIR } = await import(BASE + '/core/ir.js');

let pass = 0, fail = 0;
const t = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? '✓' : '✗ FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };

/* ---------- 公共夹具 ---------- */
const REAL_PART = { lcsc_id: 'C42411073', mpn: 'IP5389_CN', manufacturer: 'Injoinic', category: 'mcu', package: 'QFN', stock: 294, price_q100: 1.95, description: '移动电源SOC' };
setPartsBackend({ id: 'mock', async searchParts() { return [REAL_PART]; } });

const FINAL_PLAN = {
  projectName: '测试充电宝',
  requirements: [{ id: 'R1', text: '10000mAh 充电宝', kind: 'hardware' }],
  architecture: {
    schemeId: null, rationale: '接地 BOM 测试', alternatives: [],
    bom: [
      { id: 'mcu', name: 'IP5389_CN', role: '主控', vendor: 'Injoinic', note: '', compdb: { ident: 'C42411073', mpn: 'IP5389_CN', stock: 294, price_q100: 1.95 } },
      { id: 'fake', name: 'GHOST-1', role: '幻觉件', vendor: 'X', note: '', compdb: { ident: 'C_NOT_SEEN', mpn: 'GHOST-1' } },
      { id: 'ref', name: '18650×2', role: '电池组', vendor: 'Generic', note: '参考件' },
    ],
  },
  hardware: [{ key: 'b1', type: 'battery', props: {}, reqIds: ['R1'], rationale: '储能' }],
  app: null,
  bindings: [],
  trace: [{ stage: 'architecture', title: '选型', decision: 'x', reasons: [], alternatives: [], confidence: 0.9 }],
};

/* ---------- 1. buildPrompt 工具说明 ---------- */
t('有 parts 后端时 prompt 含接地指令', buildPrompt('x', { hasParts: true }).includes('search_parts'));
t('schema 文档含 bom 可选字段', buildPrompt('x', { hasParts: true }).includes('"bom"'));

/* ---------- 2. groundBom 防幻觉（纯函数） ---------- */
{
  const plan = JSON.parse(JSON.stringify(FINAL_PLAN));
  const stripped = groundBom(plan, new Set(['C42411073']));
  t('接地行保留并标记 resolved/llm', plan.architecture.bom[0].compdb.status === 'resolved' && plan.architecture.bom[0].compdb.mode === 'llm');
  t('幻觉行剥掉 compdb', !plan.architecture.bom[1].compdb && stripped.includes('fake'));
  t('无 compdb 的参考行不受影响', !plan.architecture.bom[2].compdb);
}

/* ---------- 3. Anthropic 工具循环 ---------- */
{
  const seq = [];
  globalThis.fetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    seq.push(body.messages.length);
    const n = seq.length;
    const reply = data => ({ ok: true, json: async () => data, text: async () => '' });
    if (n === 1) {
      return reply({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tu1', name: 'search_parts', input: { query: 'IP5389' } }] });
    }
    if (n === 2) {
      const toolResult = JSON.parse(body.messages[2].content[0].content);
      seq.toolSaw = toolResult[0]?.lcsc_id;
      return reply({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tu2', name: 'validate_plan', input: { plan: FINAL_PLAN } }] });
    }
    const vres = JSON.parse(body.messages[4].content[0].content);
    seq.validateErrors = vres.errors;
    return reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(FINAL_PLAN) }] });
  };
  setLLMConfig({ vendor: 'anthropic', apiKey: 'test-key', model: 'claude-test' });
  const plan = await llmProvider.generate({ prdText: '做一个 10000mAh 充电宝' });
  t('anthropic 循环走了 3 轮', seq.length === 3, JSON.stringify(seq));
  t('search_parts 工具真实执行（mock 后端结果回喂）', seq.toolSaw === 'C42411073', String(seq.toolSaw));
  t('validate_plan 工具执行且通过', Array.isArray(seq.validateErrors) && seq.validateErrors.length === 0, JSON.stringify(seq.validateErrors));
  t('最终 plan 返回', plan.projectName === '测试充电宝');
  t('接地行保留', plan.architecture.bom[0].compdb?.status === 'resolved');
  t('幻觉行被剥离并记入 trace', !plan.architecture.bom[1].compdb && plan.trace.some(s => s.title === 'BOM 接地校验'));
}

/* ---------- 4. OpenAI 工具循环 ---------- */
{
  let n = 0;
  globalThis.fetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    n++;
    const reply = data => ({ ok: true, json: async () => data, text: async () => '' });
    if (n === 1) {
      if (!body.tools?.length || body.response_format) return reply({ choices: [{ message: { content: 'BAD: 工具没带或错带 response_format' } }] });
      return reply({ choices: [{ message: { tool_calls: [{ id: 'c1', function: { name: 'search_parts', arguments: '{"query":"IP5389"}' } }] } }] });
    }
    return reply({ choices: [{ message: { content: '```json\n' + JSON.stringify(FINAL_PLAN) + '\n```' } }] });
  };
  setLLMConfig({ vendor: 'openai', apiKey: 'test-key', model: 'gpt-test' });
  const plan = await llmProvider.generate({ prdText: '做一个充电宝' });
  t('openai 循环 2 轮收敛（工具声明正确）', n === 2 && plan.projectName === '测试充电宝');
  t('openai 围栏 JSON 容错解析', plan.architecture.bom.length === 3);
}

/* ---------- 5. pipeline：plan.architecture.bom 覆盖 ---------- */
{
  registerProvider({ id: 'stub', name: 'stub', async generate() { const p = JSON.parse(JSON.stringify(FINAL_PLAN)); groundBom(p, new Set(['C42411073'])); return p; } });
  await runGeneration({ prdText: 'x', providerId: 'stub' });
  const ir = store.get();
  t('IR 校验通过', validateIR(ir).length === 0, validateIR(ir).join(';'));
  t('接地 BOM 覆盖方案库快照', ir.modules.architecture.bom.length === 3 && ir.modules.architecture.bom[0].compdb?.ident === 'C42411073');
  t('schemeId=null 时拓扑为空不报错', Array.isArray(ir.modules.architecture.topology.nodes));
}

/* ---------- 6. 无 parts 后端时降级 ---------- */
{
  setPartsBackend(null);
  let sawTools = null;
  globalThis.fetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    sawTools = (body.tools || []).map(t => t.name);
    return { ok: true, json: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(FINAL_PLAN) }] }), text: async () => '' };
  };
  setLLMConfig({ vendor: 'anthropic', apiKey: 'test-key' });
  const plan = await llmProvider.generate({ prdText: 'x' });
  t('无后端时只注入 validate_plan 工具', JSON.stringify(sawTools) === '["validate_plan"]', JSON.stringify(sawTools));
  t('未检索 → 所有 compdb 字段被剥离', plan.architecture.bom.every(r => !r.compdb));
}

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
