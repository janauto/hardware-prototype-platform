/* ============================================================
 * services/compdb-materialize.js — BOM 实料化（compdb 元器件库对接）
 *
 * 把 architecture.bom 里的"参考器件"（纸上型号）落到 61 万件真实库：
 *   每行走两条通道之一：
 *     锚定通道：行名里有型号样式 token → search_components 精确锚定
 *     选型通道：行映射到 compdb 注册品类 → select_bom 确定性选型（带备选+分数）
 *   然后整套 BOM 跑 verify_bom（红黄绿 8 规则）/ price_bom / bom_risk。
 *
 * 边界（明确降级，勿"帮忙"扩大）：
 *   - 映射不到且锚定不中的行保留参考件并标注，绝不盲选
 *   - 只读集成：不调用 add_private_component
 *   - 选型结果不改变固件生成目标（固件仍绑 AW31N）
 *
 * 纯逻辑与 IO 分离：classifyRow/buildDomains/pickAnchor 为纯函数，
 * materializeBom 只依赖注入的 client（node 测试用 mock client）。
 * ============================================================ */

import { makeTraceStep } from '../core/ir.js';

export const PROVIDER_ID = 'compdb';

/* ---------- 行分类：关键词 → compdb 品类 key ---------- */
const CATEGORY_RULES = [
  { re: /mcu|主控|soc|单片机/i, category: 'mcu' },
  { re: /pd协商|pd sink|协商芯片|快充协议芯片/i, category: 'interface' },
  { re: /电量计|gauge|fuel/i, category: 'power' },
  { re: /ldo|dc-?dc|buck|boost|稳压|电源管理|pmic/i, category: 'power' },
  { re: /ntc|热敏|温度传感/i, category: 'sensor' },
  { re: /led|指示灯|发光/i, category: 'led' },
  { re: /usb|母座|连接器|type-?c|排针/i, category: 'conn' },
  { re: /电阻|resistor/i, category: 'rc' },
  { re: /电容|capacitor|mlcc/i, category: 'rc' },
  { re: /晶振|crystal|振荡/i, category: 'xtal' },
  { re: /flash|eeprom|存储/i, category: 'memory' },
  { re: /mos|三极管|transistor/i, category: 'transistor' },
  { re: /二极管|diode|tvs|肖特基/i, category: 'diode' },
  { re: /wifi|蓝牙|ble|射频|lora|无线/i, category: 'rf' },
];

/** 库内弱覆盖、明确不实料化的行（电芯/屏模组/电声件等） */
const SKIP_RULE = /电芯|电池组|battery|屏|oled|lcd|蜂鸣|马达|喇叭|speaker|外壳/i;

/** 型号样式 token：字母打头+连续数字（HUSB238 / CW2015 / AW313A / B3950） */
const PN_RE = /\b[A-Z]{1,4}[0-9]{3,}[A-Z0-9_-]*\b/i;

/** 锚定查询提示：无型号 token 时按语义补一个可命中 FTS 的英文查询 */
const QUERY_HINTS = [
  { re: /usb-?c|type-?c/i, query: 'Type-C' },
  { re: /usb-?a\b|usb-a母座/i, query: 'USB-A' },
  { re: /ntc|热敏/i, query: 'NTC' },
];

/** 分类一行参考 BOM：返回解析出的数量、锚定查询序列、品类映射、封装限制 */
export function classifyRow(row) {
  const hay = `${row.id || ''} ${row.name || ''} ${row.role || ''} ${row.note || ''}`;
  const qtyMatch = (row.name || '').match(/[×x*]\s*(\d+)/i);
  const qty = qtyMatch ? parseInt(qtyMatch[1], 10) : 1;

  // 跳过判定只看 id+name：note/role 里提到"电池/屏"不代表这行就是电池/屏（如"贴在电池组上"的 NTC）
  if (SKIP_RULE.test(`${row.id || ''} ${row.name || ''}`)) {
    return { qty, queries: [], category: null, packageAllow: null, skip: true };
  }

  const category = CATEGORY_RULES.find(r => r.re.test(hay))?.category || null;
  const queries = [];
  const pn = (row.name || '').match(PN_RE);
  if (pn) queries.push(pn[0]);
  for (const h of QUERY_HINTS) if (h.re.test(hay) && !queries.includes(h.query)) queries.push(h.query);

  const pkg = (row.name || '').match(/\b(0201|0402|0603|0805|1206)\b/);
  return { qty, queries, category, packageAllow: pkg ? [pkg[1]] : null, skip: false };
}

/* ---------- 电压域：从架构方案 power 字段推导 ---------- */
export function buildDomains(architecture) {
  const text = JSON.stringify(architecture?.power || {}) + ' ' + (architecture?.rationale || '');
  const volts = new Set();
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s*V\b/gi)) {
    const v = parseFloat(m[1]);
    if (v > 0 && v <= 48) volts.add(v);
  }
  if (!volts.size) volts.add(5.0);
  return [...volts].sort((a, b) => a - b)
    .map(v => ({ name: String(v).replace('.', 'V') === String(v) ? `${v}V` : `${String(v).replace('.', 'V')}`, nominal_v: v }));
}

/* ---------- 锚定命中优选：MPN 前缀匹配 > 品类吻合有货 > 有货 > 首条 ---------- */
export function pickAnchor(hits, query, category) {
  if (!Array.isArray(hits) || !hits.length || hits[0]?.error) return null;
  const q = query.toLowerCase();
  const stocked = hits.filter(h => (h.stock || 0) > 0);
  return stocked.find(h => (h.mpn || '').toLowerCase().startsWith(q))
    || (category && stocked.find(h => h.category === category))
    || stocked[0]
    || hits[0];
}

const identOf = c => c.lcsc_id || c.internal_pn || c.mpn;
const fmtPrice = p => (p == null ? '缺价' : `¥${p}`);

/* ---------- 主流程 ---------- */
/**
 * @param {object} ir        当前 IR（只读）
 * @param {object} client    CompdbClient 或同形 mock（async call(name, args)）
 * @param {number} qty       取价数量档
 * @param {(s:string)=>void} onStatus
 * @returns {{ rows, resolved, unresolved, verify, price, risk, traceSteps, summary }}
 */
export async function materializeBom({ ir, client, qty = 100, onStatus = () => {} }) {
  const srcRows = ir.modules.architecture.bom;
  if (!srcRows?.length) throw new Error('当前工程没有 BOM（先一键生成）');

  onStatus('连接 compdb…');
  const categories = await client.call('list_categories');
  const available = new Set((categories || []).filter(c => c.key && c.part_count > 0).map(c => c.key));

  const domains = buildDomains(ir.modules.architecture);
  const defaultDomain = domains[0]?.name || null;

  /* 每行解析 + 锚定通道 */
  const states = [];
  for (const row of srcRows) {
    const cls = classifyRow(row);
    const st = { row, cls, mode: null, comp: null, alternates: [], scores: null, why: '' };
    states.push(st);
    if (cls.skip) { st.why = '库内弱覆盖品类（电芯/屏模组等），保留参考件'; continue; }
    for (const q of cls.queries) {
      onStatus(`锚定检索 ${row.name}（${q}）…`);
      const hits = await client.call('search_components', { query: q, limit: 5 });
      const hit = pickAnchor(hits, q, cls.category);
      if (hit) { st.mode = 'anchor'; st.comp = hit; st.query = q; break; }
    }
  }

  /* 选型通道：锚定未中且品类可用的行，合并成一个 spec 一次求解 */
  const selectStates = states.filter(s => !s.comp && !s.cls.skip && s.cls.category && available.has(s.cls.category));
  if (selectStates.length) {
    onStatus(`确定性选型 ${selectStates.length} 行…`);
    const spec = {
      spec_version: '1',
      project: ir.meta.name || 'proto-sim',
      description: '由 PROTO//SIM 架构 BOM 派生',
      constraints: { target_qty: qty, domains },
      parts: selectStates.map(s => ({
        role: s.row.id,
        category: s.cls.category,
        qty: s.cls.qty,
        domain: defaultDomain,
        ...(s.cls.packageAllow ? { package_allow: s.cls.packageAllow } : {}),
      })),
    };
    const sel = await client.call('select_bom', { spec });
    if (sel.valid === false) {
      const msg = (sel.errors || []).join('; ');
      selectStates.forEach(s => { s.why = `spec 校验未通过: ${msg}`; });
    } else {
      const byRole = new Map((sel.slots || []).map(sl => [sl.role, sl]));
      for (const s of selectStates) {
        const slot = byRole.get(s.row.id);
        if (slot?.chosen) {
          s.mode = 'select'; s.comp = slot.chosen;
          s.alternates = slot.alternates || []; s.scores = slot.scores || null;
        } else {
          s.why = slot?.infeasible_reason || '品类内无可行候选';
        }
      }
    }
  }
  for (const s of states) {
    if (!s.comp && !s.why) {
      s.why = s.cls.category ? `品类 ${s.cls.category} 在库内无件数` : '无法映射到 compdb 品类，保留参考件';
    }
  }

  /* 整套校验 / 报价 / 风险 */
  const resolved = states.filter(s => s.comp);
  const bom = {
    project: ir.meta.name || 'proto-sim',
    lines: resolved.map(s => ({
      role: s.row.id, ident: identOf(s.comp), mpn: s.comp.mpn,
      qty: s.cls.qty, domain: defaultDomain,
    })),
  };
  let verify = null, price = null, risk = null;
  if (resolved.length) {
    onStatus('工程校验（8 规则）…');
    verify = await client.call('verify_bom', { bom });
    onStatus('报价与供应链风险…');
    price = await client.call('price_bom', { bom, qty });
    risk = await client.call('bom_risk', { bom });
  }
  const priceByRole = new Map((price?.lines || []).map(l => [l.role, l]));
  const riskByRole = new Map((risk?.lines || []).map(l => [l.role, l]));

  /* 回填行（保留 id → 拓扑图引用不断）+ 推理链 */
  const rows = states.map(s => {
    if (!s.comp) {
      return { ...s.row, compdb: { status: 'unresolved', reason: s.why } };
    }
    const c = s.comp;
    const pl = priceByRole.get(s.row.id);
    const rl = riskByRole.get(s.row.id);
    return {
      ...s.row,
      name: c.mpn,
      vendor: c.manufacturer || s.row.vendor,
      note: `${s.row.note || ''}${s.row.note ? ' | ' : ''}实料 ${identOf(c)} 库存${c.stock} ${fmtPrice(pl?.unit_price ?? c.price_q100)}@${qty}`,
      refName: s.row.name,
      compdb: {
        status: 'resolved', mode: s.mode, ident: identOf(c),
        lcsc_id: c.lcsc_id || null, mpn: c.mpn, manufacturer: c.manufacturer,
        package: c.package, stock: c.stock, qty: s.cls.qty, domain: defaultDomain,
        unit_price: pl?.unit_price ?? c.price_q100 ?? null,
        risk_score: rl?.risk_score ?? c.risk_score ?? null,
        lifecycle: rl?.lifecycle_status ?? c.lifecycle_status ?? null,
        ...(s.scores ? { scores: s.scores } : {}),
        ...(s.alternates.length ? {
          alternates: s.alternates.slice(0, 3).map(a => ({
            mpn: a.mpn, ident: identOf(a), stock: a.stock, price_q100: a.price_q100,
          })),
        } : {}),
      },
    };
  });

  const unresolved = states.filter(s => !s.comp);
  const levelZh = { red: '红（存在工程阻断项）', yellow: '黄（需人工确认，多为数据不足）', green: '绿（全部通过）' };
  const traceSteps = [];
  traceSteps.push(makeTraceStep({
    stage: 'architecture',
    title: 'BOM 实料化（compdb 元器件库）',
    decision: `${resolved.length}/${states.length} 行落到真实器件；工程校验 ${verify ? levelZh[verify.level] || verify.level : '未执行'}；单套 ${price ? '¥' + price.total_per_unit : '-'} @${qty}`,
    reasons: [
      `锚定通道 ${states.filter(s => s.mode === 'anchor').length} 行（型号直查）· 选型通道 ${states.filter(s => s.mode === 'select').length} 行（确定性求解）`,
      ...(verify?.findings || []).filter(f => f.severity !== 'green').slice(0, 5)
        .map(f => `[${f.severity}] ${f.rule} ${f.rule_name}: ${f.message}`),
      ...(price?.missing_price?.length ? [`缺价行: ${price.missing_price.join(', ')}`] : []),
      ...unresolved.map(s => `未实料化 ${s.row.name}: ${s.why}`),
    ],
    confidence: verify ? (verify.level === 'green' ? 0.9 : verify.level === 'yellow' ? 0.7 : 0.4) : 0.3,
    providerId: PROVIDER_ID,
  }));
  for (const s of states.filter(x => x.mode === 'select')) {
    traceSteps.push(makeTraceStep({
      stage: 'architecture',
      title: `选型 ${s.row.name} → ${s.comp.mpn}`,
      decision: `${s.comp.manufacturer || ''} ${s.comp.mpn}（${identOf(s.comp)}，${s.comp.package || '-'}，库存 ${s.comp.stock}）`,
      reasons: s.scores ? [`综合分 ${(s.scores.total ?? 0).toFixed(3)}（价格/供应/风险加权）`] : [],
      alternatives: s.alternates.slice(0, 3).map(a => ({
        option: `${a.mpn}（${identOf(a)}）`,
        whyNot: `综合分低于选中件（库存 ${a.stock}，${fmtPrice(a.price_q100)}@100）`,
      })),
      confidence: 0.8,
      providerId: PROVIDER_ID,
    }));
  }

  return {
    rows, resolved: resolved.length, unresolved: unresolved.length,
    verify, price, risk, traceSteps,
    summary: {
      at: new Date().toISOString(), qty,
      verifyLevel: verify?.level || null,
      totalPerUnit: price?.total_per_unit ?? null,
      domains,
    },
  };
}

/** 落库：一个事务 = 一次撤销单元（回填 BOM + 汇总数据 + 追加推理链） */
export function applyMaterialization(store, result) {
  store.tx(draft => {
    draft.modules.architecture.bom = result.rows;
    draft.modules.architecture.compdb = {
      summary: result.summary,
      verify: result.verify,
      price: result.price,
      risk: result.risk,
    };
    for (const t of result.traceSteps) draft.trace.push(t);
  }, 'BOM 实料化（compdb）');
}
