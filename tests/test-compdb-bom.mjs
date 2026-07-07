/* 无头测试：compdb BOM 实料化（mock client，不依赖真实 server/库） */
import { fileURLToPath } from 'node:url';
const BASE = fileURLToPath(new URL('../src', import.meta.url));
const { store } = await import(BASE + '/core/store.js');
const { registerProvider } = await import(BASE + '/gen/providers/registry.js');
const { ruleProvider } = await import(BASE + '/gen/providers/rule.js');
const { runGeneration } = await import(BASE + '/gen/pipeline.js');
const { SAMPLE_POWERBANK } = await import(BASE + '/domain/samples.js');
const { EXPORTERS } = await import(BASE + '/modules/exporters.js');
const { validateIR } = await import(BASE + '/core/ir.js');
const { classifyRow, buildDomains, pickAnchor, materializeBom, applyMaterialization } =
  await import(BASE + '/services/compdb-materialize.js');

let pass = 0, fail = 0;
const t = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? '✓' : '✗ FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };

/* 1. 纯函数：行分类 */
const c1 = classifyRow({ id: 'pd_chip', name: 'HUSB238', role: 'PD协商芯片', note: 'PD Sink' });
t('PN 锚定 token 提取', c1.queries.includes('HUSB238'));
t('PD 行映射 interface', c1.category === 'interface');
const c2 = classifyRow({ id: 'leds', name: 'LED 0603×4', role: '电量指示灯', note: '' });
t('×N 数量解析', c2.qty === 4, String(c2.qty));
t('封装限制提取', JSON.stringify(c2.packageAllow) === '["0603"]');
t('LED 行映射 led', c2.category === 'led');
const c3 = classifyRow({ id: 'battery', name: '18650锂电芯×2', role: '电池组', note: '' });
t('电芯行明确跳过', c3.skip === true && c3.qty === 2);
const c3b = classifyRow({ id: 'ntc1', name: 'NTC 10K', role: '电池温度', note: '贴在电池组上' });
t('note 提到电池组的 NTC 不被误跳过', c3b.skip === false && c3b.queries.includes('NTC'), JSON.stringify(c3b));
const c4 = classifyRow({ id: 'usb_c', name: 'USB-C母座', role: '输入接口', note: '支持PD协议' });
t('USB-C 行有查询提示', c4.queries.includes('Type-C'), JSON.stringify(c4.queries));
t('USB-C 行映射 conn', c4.category === 'conn');

/* 2. 纯函数：电压域推导 + 锚定优选 */
const doms = buildDomains({ power: { input: '5V/2A, 9V/2A', output: '5V/2.4A' } });
t('电压域推导 5V/9V', doms.some(d => d.nominal_v === 5) && doms.some(d => d.nominal_v === 9), JSON.stringify(doms));
const hits = [
  { mpn: 'OTHER1', stock: 0, category: 'interface', lcsc_id: 'C1' },
  { mpn: 'HUSB238A-X', stock: 50, category: 'power', lcsc_id: 'C2' },
  { mpn: 'HUSB238_002DD', stock: 6243, category: 'interface', lcsc_id: 'C3' },
];
t('锚定优选 MPN 前缀+有货', pickAnchor(hits, 'HUSB238', 'interface').lcsc_id === 'C2' || pickAnchor(hits, 'HUSB238', 'interface').lcsc_id === 'C3');
t('锚定空命中返回 null', pickAnchor([], 'X', null) === null && pickAnchor([{ error: 'x' }], 'X', null) === null);

/* 3. 全链路（mock client） */
registerProvider(ruleProvider);
await runGeneration({ prdText: SAMPLE_POWERBANK, providerId: 'rule' });

const CATALOG = { HUSB238: { id: 1, lcsc_id: 'C7471904', mpn: 'HUSB238_002DD', manufacturer: 'Hynetek', category: 'interface', package: 'DFN-10', stock: 6243, price_q100: 0.4, risk_score: 0, lifecycle_status: 'active' } };
const calls = [];
const mockClient = {
  async call(name, args) {
    calls.push(name);
    if (name === 'list_categories') {
      return ['mcu', 'power', 'rc', 'interface', 'sensor', 'led', 'conn'].map(k => ({ key: k, part_count: 100 }));
    }
    if (name === 'search_components') {
      if (args.query === 'HUSB238') return [CATALOG.HUSB238];
      if (/^(IP5389|IP5328|AW31|AW313)/i.test(args.query)) {
        return [{ id: 2, lcsc_id: 'C_MCU', mpn: args.query + '-QFN', manufacturer: 'Injoinic', category: 'mcu', package: 'QFN', stock: 800, price_q100: 5.2, risk_score: 3, lifecycle_status: 'active' }];
      }
      return [];
    }
    if (name === 'select_bom') {
      const slots = args.spec.parts.map(p => ({
        role: p.role,
        chosen: { id: 9, lcsc_id: `C_${p.role}`, mpn: `SEL-${p.role.toUpperCase()}`, manufacturer: 'MockCo', category: p.category, package: (p.package_allow || [null])[0], stock: 1000, price_q100: 0.1, risk_score: 5, lifecycle_status: 'active' },
        alternates: [{ id: 10, lcsc_id: `C_${p.role}_alt`, mpn: `ALT-${p.role}`, stock: 10, price_q100: 0.2 }],
        scores: { total: 0.87 },
      }));
      return { valid: true, feasible: true, slots, bom: {} };
    }
    if (name === 'verify_bom') return { level: 'yellow', findings: [{ rule: 'R03', rule_name: '存储余量', severity: 'yellow', message: '数据不足', parts: [], evidence: [] }], checked_rules: ['R01'] };
    if (name === 'price_bom') return { qty: args.qty, lines: args.bom.lines.map(l => ({ role: l.role, ident: l.ident, mpn: l.mpn, qty: l.qty, unit_price: 0.4, line_total: 0.4 * l.qty })), total_per_unit: 3.21, missing_price: [] };
    if (name === 'bom_risk') return { lines: args.bom.lines.map(l => ({ role: l.role, ident: l.ident, mpn: l.mpn, risk_score: 12, lifecycle_status: 'active', event_count: 0, stock: 500 })) };
    throw new Error('mock 未实现: ' + name);
  },
};

const before = store.get();
const bomLen = before.modules.architecture.bom.length;
const traceLen = before.trace.length;
t('生成后 BOM 非空（前置）', bomLen > 0, String(bomLen));

const result = await materializeBom({ ir: before, client: mockClient, qty: 100 });
t('调用链含校验/报价/风险', ['verify_bom', 'price_bom', 'bom_risk'].every(x => calls.includes(x)));
t('行数守恒', result.rows.length === bomLen, `${result.rows.length}/${bomLen}`);
t('存在锚定行（型号直查命中）', result.rows.some(r => r.compdb?.mode === 'anchor'));
t('存在选型行', result.rows.some(r => r.compdb?.mode === 'select'));
t('未实料化行保留原名并标注', result.rows.filter(r => r.compdb?.status === 'unresolved').every(r => r.compdb.reason));
t('实料行保留拓扑 id', result.rows.every((r, i) => r.id === before.modules.architecture.bom[i].id));
t('汇总带校验级别与单套价', result.summary.verifyLevel === 'yellow' && result.summary.totalPerUnit === 3.21);
t('推理链步骤生成', result.traceSteps.length >= 1 && result.traceSteps[0].stage === 'architecture');
t('选型步骤带备选', result.traceSteps.some(s => s.alternatives?.length > 0));

/* 4. 落库 + 撤销 */
applyMaterialization(store, result);
const after = store.get();
t('IR 校验仍通过', validateIR(after).length === 0, validateIR(after).join(';'));
t('BOM 已回填真实器件', after.modules.architecture.bom.some(r => r.compdb?.status === 'resolved'));
t('compdb 汇总落库', after.modules.architecture.compdb?.summary?.verifyLevel === 'yellow');
t('推理链已追加', after.trace.length > traceLen, `${after.trace.length} > ${traceLen}`);
store.undo();
t('实料化可一步撤销', !store.get().modules.architecture.compdb, '');
store.redo();

/* 5. 导出器 */
const { filename, data } = EXPORTERS.bom_compdb.build(store.get());
t('bom_compdb 导出', filename === 'bom.compdb.json' && data.lines.length > 0);
t('导出行契约字段齐全', data.lines.every(l => l.role && l.ident && typeof l.qty === 'number'));

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
