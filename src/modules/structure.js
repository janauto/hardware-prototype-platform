/* ============================================================
 * modules/structure.js — 结构原型模块（预留位）
 *
 * 目标：配合硬件原型自动生成结构原型（外壳/机械件）。
 * 调研结论（见 调研/2026_07 竞品技术调研）：工程结构必须走
 * 参数化代码路径（OpenSCAD / Zoo KCL），输出可再生成、可参数修改
 * 的模型，而非一次性 mesh。
 *
 * 规划中的管线：
 *   1. 从板级 IR 确定性推导外壳约束：
 *      - 板轮廓（由 hardware.devices 的包围盒 + 边距）
 *      - 接口开孔（usb_c/usb_a 的位置与规格）
 *      - 按键/指示灯透出位（button/led/power_led/oled 位置）
 *   2. 约束 + 风格参数 → 生成器产出参数化代码（OpenSCAD/KCL）
 *   3. 浏览器端渲染预览（openscad-wasm）或对接 Zoo API
 *
 * IR 挂载点：ir.modules.structure = {
 *   engine: 'openscad' | 'kcl',
 *   params: { wall: 2, margin: 4, style: 'rounded' },
 *   constraints: [ { kind:'cutout'|'boss'|'window', ref:<deviceId>, ... } ],
 *   code: '<生成的参数化代码>',
 * }
 *
 * 当前仅提供约束推导的骨架实现，供未来生成器直接使用。
 * ============================================================ */

import { getDef } from '../domain/components.js';

/** 从硬件模块推导结构约束（步骤 1 的确定性部分，已可用） */
export function deriveConstraints(ir, { margin = 6 } = {}) {
  const devices = ir.modules.hardware.devices;
  if (!devices.length) return null;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const cutouts = [];
  for (const d of devices) {
    const s = getDef(d.type)?.size || { w: 90, h: 90 };
    minX = Math.min(minX, d.x); minY = Math.min(minY, d.y);
    maxX = Math.max(maxX, d.x + s.w); maxY = Math.max(maxY, d.y + s.h);
    if (['usb_c', 'usb_a'].includes(d.type)) {
      cutouts.push({ kind: 'cutout', ref: d.id, port: d.type, x: d.x, y: d.y, w: s.w, h: s.h });
    }
    if (['button', 'led', 'power_led', 'oled', 'lcd'].includes(d.type)) {
      cutouts.push({ kind: 'window', ref: d.id, part: d.type, x: d.x, y: d.y, w: s.w, h: s.h });
    }
  }
  return {
    board: { w: maxX - minX + margin * 2, h: maxY - minY + margin * 2 },
    constraints: cutouts,
  };
}

/** 结构生成入口（未实现）：接入生成器后在此产出 OpenSCAD/KCL 代码 */
export function generateStructure(/* ir, params */) {
  throw new Error('结构原型生成尚未接入 —— 扩展方法见 AGENT.md「接入结构原型生成」');
}
