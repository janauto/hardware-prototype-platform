/* ============================================================
 * gen/firmware.js — 固件代码生成（AW31N SDK 目标）
 *
 * 纯函数：IR → { files, report }。
 * 引脚自动分配（芯片推荐引脚表）、冲突检测、内存预算，
 * 输出 board_config.h / app_config.h / app_main.c 三个文件。
 *
 * 新增目标平台的方法见 AGENT.md「新增固件生成目标」。
 * ============================================================ */

import { getChipSpec } from '../domain/chips.js';
import { getDef } from '../domain/components.js';

function pinToEnum(pin) {
  const m = pin.match(/P([ABC])(\d+)/);
  if (!m) return pin;
  return `IO_PORT${m[1]}_${m[2].padStart(2, '0')}`;
}

function devName(d, idx) {
  const raw = d.props?.label || d.props?.title || d.type;
  const ascii = String(raw).replace(/[^a-zA-Z0-9_]/g, '');
  return (ascii || d.type) + (idx > 0 ? idx + 1 : '');
}

/* ---------- 引脚分配 ---------- */
export function allocatePins(devices, chipModel = 'AW313A') {
  const recommend = getChipSpec(chipModel)?.gpio_pins?.recommend;
  const pinMap = {};
  const assignments = [];
  const idx = { led: 0, button: 0, adc: 0, pwm: 0 };

  devices.forEach(dev => {
    let pin = null, enumName = null;
    switch (dev.type) {
      case 'led': case 'power_led':
        pin = recommend?.led[idx.led] || null;
        if (pin) { enumName = pinToEnum(pin); idx.led++; }
        break;
      case 'button':
        pin = recommend?.button[idx.button] || null;
        if (pin) { enumName = pinToEnum(pin); idx.button++; }
        break;
      case 'temp': case 'humidity': case 'light':
        pin = recommend?.adc[idx.adc] || null;
        if (pin) { enumName = `AD_CH_IO_${pin}`; idx.adc++; }
        break;
      case 'battery':
        pin = 'VBAT(PMU)'; enumName = 'AD_CH_PMU_VBAT'; // 电池电压必须走 PMU 通道
        break;
      case 'buzzer': case 'motor':
        pin = recommend?.pwm[idx.pwm] || null;
        if (pin) { enumName = pinToEnum(pin); idx.pwm++; }
        break;
      case 'oled': case 'lcd': case 'chip_pd': case 'chip_gauge':
        pin = 'I2C0'; enumName = 'PA10(SCL)/PA11(SDA)';
        break;
      default:
        pin = 'N/A'; enumName = 'N/A';
    }
    if (pin === null) { pin = '未分配'; enumName = '⚠ 推荐引脚耗尽'; }
    pinMap[dev.id] = { pin, enumName, type: dev.type };
    if (pin !== 'N/A') assignments.push({ devId: dev.id, name: devName(dev, 0), pin, enumName, type: dev.type });
  });
  return { pinMap, assignments };
}

export function validatePins(assignments) {
  const used = new Map();
  const conflicts = [];
  for (const { devId, pin, enumName } of assignments) {
    if (['N/A', 'I2C0', '未分配'].includes(pin) || pin.includes('PMU')) continue;
    if (used.has(pin)) conflicts.push({ pin, devices: [used.get(pin), devId], message: `引脚 ${pin} (${enumName}) 被多个设备占用` });
    else used.set(pin, devId);
  }
  return { valid: conflicts.length === 0, conflicts };
}

/* ---------- 内存预算 ---------- */
export function estimateMemory(devices, chipModel = 'AW313A') {
  const mem = getChipSpec(chipModel)?.memory || {};
  const base = {
    sys_stack: parseInt(mem.sys_stack) || 0x600,
    usr_stack: parseInt(mem.usr_stack) || 0x500,
    sys_heap: parseInt(mem.sys_heap) || 0x2C0,
    bt_nk_ram: parseInt(mem.bt_nk_ram) || 0x660,
    bt_nv_ram: parseInt(mem.bt_nv_ram) || 0xCC0,
  };
  const app_data = devices.length * 64;
  const buffers = 512;
  const total = Object.values(base).reduce((a, b) => a + b, 0) + app_data + buffers;
  const available = 7168;
  return { base, app_data, buffers, total, available, usage_percent: Math.round(total / available * 100), enough: total < available };
}

/* ---------- 文件生成 ---------- */
function genBoardConfig(devices, pinMap, projectName) {
  const lines = [
    '#ifndef BOARD_CONFIG_H', '#define BOARD_CONFIG_H', '',
    `/* ${projectName} — 板级配置（PROTO//SIM 自动生成） */`, '',
  ];
  devices.forEach((d, i) => {
    const info = pinMap[d.id];
    if (info?.enumName && info.enumName !== 'N/A') {
      lines.push(`#define TCFG_${devName(d, 0).toUpperCase()}_PIN    ${info.enumName}  // ${info.pin} (${getDef(d.type)?.name || d.type})`);
    }
  });
  lines.push('', '#define TCFG_SYS_LVD_EN        1  // 低电检测', '#define TCFG_UART0_BAUDRATE    1000000', '', '#endif // BOARD_CONFIG_H');
  return lines.join('\n');
}

function genAppConfig(mem) {
  const b = mem.base;
  const hex = v => '0x' + v.toString(16).toUpperCase();
  return `#ifndef APP_CONFIG_H
#define APP_CONFIG_H

#include "board_config.h"

/* 内存配置（AW313A 总 RAM ~7KB，当前预算 ${mem.usage_percent}%） */
#define SYS_STACK_SIZE    ${hex(b.sys_stack)}
#define USR_STACK_SIZE    ${hex(b.usr_stack)}
#define SYS_HEAP_SIZE     ${hex(b.sys_heap)}
#define BT_NK_RAM_SIZE    ${hex(b.bt_nk_ram)}
#define BT_NV_RAM_SIZE    ${hex(b.bt_nv_ram)}

/* 电源配置 */
#define LOW_POWER_CHECK_INTERVAL   2000  // ms
#define LOW_POWER_VOL              2500  // mV
#define BATTERY_FULL_VALUE         4200  // mV (1S)
#define OVER_TEMP_C                45    // 过温保护阈值（新国标）

#endif // APP_CONFIG_H
`;
}

function genDeviceInit(d, pinInfo) {
  const name = devName(d, 0);
  const macro = name.toUpperCase();
  switch (d.type) {
    case 'led':
      return `
/* LED: ${name} (${pinInfo.pin}) */
static void ${name}_init(void) { gpio_set_mode(IO_PORT_SPILT(TCFG_${macro}_PIN), PORT_OUTPUT_LOW); }
static void ${name}_on(void)   { gpio_write(TCFG_${macro}_PIN, 1); }
static void ${name}_off(void)  { gpio_write(TCFG_${macro}_PIN, 0); }`;
    case 'button':
      return `
/* 按键: ${name} (${pinInfo.pin}) */
static void ${name}_init(void) { gpio_set_mode(IO_PORT_SPILT(TCFG_${macro}_PIN), PORT_INPUT_PULLUP_10K); }
static u8   ${name}_read(void) { return gpio_read(TCFG_${macro}_PIN) == 0; }`;
    case 'battery':
      return `
/* 电池监控: ${name} (AD_CH_PMU_VBAT) */
static void ${name}_init(void) { adc_add_sample_ch(AD_CH_PMU_VBAT); }
static u16  ${name}_vbat_mv(void) { return adc_get_voltage(AD_CH_PMU_VBAT); }
static u8   ${name}_soc(void) {
    u16 v = ${name}_vbat_mv();
    if (v >= BATTERY_FULL_VALUE) return 100;
    if (v <= 3000) return 0;
    return (u8)((v - 3000) * 100 / (BATTERY_FULL_VALUE - 3000));
}`;
    case 'temp':
      return `
/* 温度(NTC): ${name} (${pinInfo.pin}) */
static void ${name}_init(void) { adc_add_sample_ch(${pinInfo.enumName}); }
static int  ${name}_celsius(void) {
    u32 mv = adc_get_voltage(${pinInfo.enumName});
    return ntc_10k_mv_to_celsius(mv);  // NTC 10K B3950 查表
}`;
    case 'buzzer':
      return `
/* 蜂鸣器: ${name} (${pinInfo.pin}, PWM) */
static int ${name}_pwm_id = -1;
static void ${name}_init(void) {
    struct mcpwm_config cfg = {0};
    cfg.pwm_ch = pwm_ch0; cfg.frequency = 2000; cfg.duty = 5000;
    ${name}_pwm_id = mcpwm_init(&cfg);
}
static void ${name}_beep(u8 on) { on ? mcpwm_start(${name}_pwm_id) : mcpwm_pause(${name}_pwm_id); }`;
    case 'oled':
      return `
/* OLED(SSD1306): ${name} (I2C0 ${d.props?.addr || '0x3C'}) */
static void ${name}_init(void) {
    iic_init(0, NULL);
    static const u8 seq[] = {0xAE,0xD5,0x80,0xA8,0x3F,0x8D,0x14,0xA1,0xC8,0xAF};
    for (u8 i = 0; i < sizeof(seq); i++)
        i2c_master_write_nbytes_to_device_reg(0, ${d.props?.addr || '0x3C'}, 0x00, 1, &seq[i], 1);
}`;
    case 'usb_c':
      return `
/* USB-C 充电路径: ${name}（P33 充电模块） */
static void ${name}_init(void) {
    CHARGE_EN(1); CHARGE_mA_SEL(300);
    CHARGE_FULL_V_SEL(0); CHARGE_FULL_mA_SEL(1); CHG_TRICKLE_EN(1);
}
static void charge_start(void) { CHGGO_EN(1); }
static void charge_stop(void)  { CHGGO_EN(0); }`;
    case 'usb_a':
      return `
/* USB-A 5V 输出: ${name}（P33 LDO5V） */
static void ${name}_init(void) { }
static void output_5v(u8 en)   { L5V_LOAD_EN(en); }`;
    default:
      return `\n/* ${name} (${d.type}) — 该组件暂无 AW31N 代码模板，见 AGENT.md 扩展 */`;
  }
}

/** 事件分发：联动规则 → C 状态机 */
function genEventDispatch(ir) {
  const entities = [...ir.modules.hardware.devices, ...ir.modules.app.widgets];
  const nameOf = id => { const e = entities.find(x => x.id === id); return e ? devName(e, 0) : id; };
  const hwIds = new Set(ir.modules.hardware.devices.map(d => d.id));
  const bySrc = {};
  for (const b of ir.modules.logic.bindings) {
    if (!hwIds.has(b.from)) continue; // App 侧事件走 BLE 通道，此处只生成硬件本地状态机
    (bySrc[b.from] = bySrc[b.from] || []).push(b);
  }
  let out = '\n/* ---- 事件→动作 状态机（由联动规则生成） ---- */\nvoid on_event(u16 src_id, u16 ev, int value) {\n';
  for (const [src, list] of Object.entries(bySrc)) {
    out += `    if (src_id == ID_${nameOf(src).toUpperCase()}) {\n`;
    for (const b of list) {
      const guard = b.condition ? ` && value ${b.condition}` : '';
      const comment = b.condition ? '   // 条件保护' : '';
      const arg = b.transform ? JSON.stringify(b.transform) : (b.arg ? JSON.stringify(b.arg) : '');
      out += `        if (ev == EV_${String(b.event).toUpperCase()}${guard}) ${nameOf(b.to)}_${b.action}(${arg});${comment}\n`;
    }
    out += '    }\n';
  }
  out += '}\n';
  return out;
}

function genAppMain(ir, pinMap, projectName) {
  const devices = ir.modules.hardware.devices;
  const inits = devices.map(d => genDeviceInit(d, pinMap[d.id])).join('\n');
  const initCalls = devices.map(d => `    ${devName(d, 0)}_init();`).join('\n');
  return `/* ============================================================
 * app_main.c — ${projectName}
 * 由 PROTO//SIM 生成 · 目标: JIELI AW31N SDK v1.3.0
 * 参考: apps/app/bsp/start/bd47/main.c
 * ⚠ 引脚/I2C 地址需按实际原理图核对
 * ============================================================ */

#include "includes.h"
#include "app_config.h"
#include "gpio.h"
#include "gpadc.h"
#include "sys_timer.h"
#include "mcpwm.h"
#include "iic_api.h"
#include "asm/power/p33/charge_hw.h"

/* ========== 设备驱动 ========== */
${inits}
${genEventDispatch(ir)}
/* ========== 周期任务 ========== */
static void app_scan(void *priv) {
${devices.some(d => d.type === 'battery') ? '    on_event(ID_BATTERY, EV_LEVELCHANGE, ' + devName(devices.find(d => d.type === 'battery'), 0) + '_soc());\n' : ''}${devices.some(d => d.type === 'temp') ? '    on_event(ID_TEMP, EV_CHANGE, ' + devName(devices.find(d => d.type === 'temp'), 0) + '_celsius());  // >45 触发过温保护\n' : ''}}

/* ========== 主入口 ========== */
void app_main(void) {
${initCalls}
    sys_timer_add(NULL, app_scan, LOW_POWER_CHECK_INTERVAL);
}
`;
}

/* ---------- 主入口 ---------- */
export function generateFirmware(ir) {
  const devices = ir.modules.hardware.devices;
  const projectName = ir.meta.name || 'proto';
  const { pinMap, assignments } = allocatePins(devices);
  const validation = validatePins(assignments);
  const memory = estimateMemory(devices);

  const files = {
    'board_config.h': genBoardConfig(devices, pinMap, projectName),
    'app_config.h': genAppConfig(memory),
    'app_main.c': genAppMain(ir, pinMap, projectName),
  };
  const warnings = [];
  if (!validation.valid) warnings.push(...validation.conflicts.map(c => c.message));
  if (!memory.enough) warnings.push(`内存不足！预计 ${memory.total}B / 可用 ${memory.available}B`);
  assignments.filter(a => a.pin === '未分配').forEach(a => warnings.push(`${a.name} 未分配到引脚（推荐引脚耗尽）`));

  return { files, report: { target: 'AW31N', pins: { assignments, validation }, memory, warnings } };
}
