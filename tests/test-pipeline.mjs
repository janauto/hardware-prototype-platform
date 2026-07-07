/* 无头测试：规则生成器 → 管线落库 → 原子修改/撤销 → 固件生成 → 模块导出 */
import { fileURLToPath } from 'node:url';
const BASE = fileURLToPath(new URL('../src', import.meta.url));
const { store } = await import(BASE + '/core/store.js');
const { registerProvider, validatePlan } = await import(BASE + '/gen/providers/registry.js');
const { ruleProvider } = await import(BASE + '/gen/providers/rule.js');
const { runGeneration } = await import(BASE + '/gen/pipeline.js');
const { SAMPLE_POWERBANK } = await import(BASE + '/domain/samples.js');
const { generateFirmware } = await import(BASE + '/gen/firmware.js');
const { EXPORTERS } = await import(BASE + '/modules/exporters.js');
const { validateIR } = await import(BASE + '/core/ir.js');
const { emit, applyTransform, evalCond } = await import(BASE + '/core/engine.js');

let pass = 0, fail = 0;
const t = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? '✓' : '✗ FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };

registerProvider(ruleProvider);

/* 1. 生成 */
const plan = await runGeneration({ prdText: SAMPLE_POWERBANK, providerId: 'rule' });
const ir = store.get();
t('plan 校验通过', validatePlan(plan).length === 0, validatePlan(plan).join(';'));
t('IR 校验通过', validateIR(ir).length === 0, validateIR(ir).join(';'));
t('识别出电池/USB-C/温度/OLED', ['battery', 'usb_c', 'temp', 'oled'].every(x => ir.modules.hardware.devices.some(d => d.type === x)));
t('硬件数量 ≥ 8', ir.modules.hardware.devices.length >= 8, String(ir.modules.hardware.devices.length));
t('App 控件 ≥ 4', ir.modules.app.widgets.length >= 4, String(ir.modules.app.widgets.length));
t('联动 ≥ 25 条', ir.modules.logic.bindings.length >= 25, String(ir.modules.logic.bindings.length));
t('含过温保护条件规则', ir.modules.logic.bindings.some(b => b.condition === '>45'));
t('架构方案已选', ir.modules.architecture.schemeId === 'powerbank_premium_20000' || ir.modules.architecture.schemeId === 'powerbank_basic_10000', ir.modules.architecture.schemeId);
t('BOM 非空', ir.modules.architecture.bom.length > 0);
t('推理链 ≥ 3 步', ir.trace.length >= 3, String(ir.trace.length));
t('推理链含备选方案', ir.trace.some(s => s.alternatives?.length > 0));
t('实体带 rationale', ir.modules.hardware.devices.every(d => d.origin.rationale));
t('需求条目已提取', ir.requirements.length >= 10, String(ir.requirements.length));
console.log('  架构理由:', ir.modules.architecture.rationale);

/* 2. 原子修改 + 撤销 */
const dev = ir.modules.hardware.devices[0];
const idx = 0;
store.apply([{ op: 'replace', path: `/modules/hardware/devices/${idx}/props/label`, value: '主电池' }], '改名');
t('patch 生效', store.get().modules.hardware.devices[0].props.label === '主电池');
store.undo();
t('撤销生效', store.get().modules.hardware.devices[0].props.label !== '主电池');
store.redo();
t('重做生效', store.get().modules.hardware.devices[0].props.label === '主电池');

/* 3. 锁定 + 重新生成 */
const lockIdx = store.get().modules.hardware.devices.findIndex(d => d.type === 'battery');
store.apply([
  { op: 'replace', path: `/modules/hardware/devices/${lockIdx}/locked`, value: true },
  { op: 'replace', path: `/modules/hardware/devices/${lockIdx}/props/capacity`, value: '20000mAh' },
], '锁定电池');
const lockedId = store.get().modules.hardware.devices[lockIdx].id;
await runGeneration({ prdText: SAMPLE_POWERBANK, providerId: 'rule', scope: 'hardware' });
const ir3 = store.get();
const keptBattery = ir3.modules.hardware.devices.find(d => d.id === lockedId);
t('锁定实体在重新生成后保留', !!keptBattery && keptBattery.props.capacity === '20000mAh');
t('重新生成后 IR 仍有效', validateIR(ir3).length === 0, validateIR(ir3).join(';'));
t('重新生成后绑定引用完整', ir3.modules.logic.bindings.length >= 25, String(ir3.modules.logic.bindings.length));

/* 4. 仿真引擎（无 DOM 钩子） */
const usbc = ir3.modules.hardware.devices.find(d => d.type === 'usb_c');
const battery = ir3.modules.hardware.devices.find(d => d.type === 'battery');
emit(usbc.id, 'plugIn', true);
const batState = store.stateOf(battery.id, {});
t('USB-C plugIn → 电池进入充电', batState.charging === true);
clearInterval(batState._t); // 清掉计时器让 node 能退出
t('transform 模板', applyTransform('SOC {v}%', 88) === 'SOC 88%');
t('条件门 >45', evalCond('>45', 46) && !evalCond('>45', 30));

/* 5. 固件生成 */
const fw = generateFirmware(ir3);
t('固件三文件', Object.keys(fw.files).length === 3, Object.keys(fw.files).join(','));
t('引脚无冲突', fw.report.pins.validation.valid, JSON.stringify(fw.report.pins.validation.conflicts));
t('内存预算存在', fw.report.memory.total > 0, `${fw.report.memory.total}B/${fw.report.memory.available}B ${fw.report.memory.usage_percent}%`);
t('app_main 含过温保护', fw.files['app_main.c'].includes('>45') || fw.files['app_main.c'].includes('45'));

/* 6. 模块导出 */
for (const [id, ex] of Object.entries(EXPORTERS)) {
  try {
    const { filename, data } = ex.build(ir3);
    const roundtrip = JSON.parse(JSON.stringify(data));
    t(`导出 ${id}`, !!filename && !!roundtrip);
  } catch (e) { t(`导出 ${id}`, false, e.message); }
}

/* 7. 整工程存档回载 */
const archive = JSON.parse(JSON.stringify(EXPORTERS.project.build(ir3).data));
store.load(archive);
t('存档回载', store.get().meta.name === ir3.meta.name);

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
