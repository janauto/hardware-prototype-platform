/* ============================================================
 * gen/providers/rule.js — 内置规则生成器
 *
 * 不依赖任何外部服务的确定性生成器：词法检索组件 + 规则推断联动。
 * 它是 LLM 生成器的「地板」与离线兜底 —— 两者输出同一种 GenerationPlan，
 * 因此 UI/管线/导出对生成引擎完全无感。
 * ============================================================ */

import { lexicalScan, scanPlatforms } from '../../domain/library-index.js';
import { getDef } from '../../domain/components.js';
import { recommendArchitecture, ARCHITECTURES } from '../../domain/architectures.js';

/* ---------- 需求条目提取 ---------- */
function extractRequirements(text) {
  const reqs = [];
  let n = 0;
  const push = (line, kind) => reqs.push({ id: 'R' + (++n), text: line, kind });
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const item = line.match(/^(?:[-*]|\d+[.、)])\s*(.+)$/);
    if (!item) continue;
    const body = item[1];
    const kind =
      /保护|国标|合规|认证|gb\s*\d|ccc|安全/i.test(body) ? 'constraint' :
      /→|->|则|时[，,]|检测到|触发|按下|插入|接入/.test(body) ? 'interaction' :
      /ios|android|安卓|小程序|app|上位机|手机/i.test(body) ? 'host' :
      lexicalScan(body).length ? 'hardware' : 'other';
    push(body, kind);
  }
  return reqs;
}

/** 找到提及某组件的需求条目 id 列表 */
function reqsMentioning(reqs, def) {
  const aliases = (def.meta?.aliases || []).map(a => a.toLowerCase());
  return reqs
    .filter(r => aliases.some(a => r.text.toLowerCase().includes(a)))
    .map(r => r.id);
}

/* ---------- 主入口 ---------- */
export const ruleProvider = {
  id: 'rule',
  name: '内置规则引擎（离线）',
  needsConfig: false,

  async generate({ prdText }) {
    const trace = [];
    const requirements = extractRequirements(prdText);

    /* 1. 组件识别 */
    const hits = lexicalScan(prdText);
    const hardware = [];
    const byType = {}; // type -> [key]
    for (const { type, matchedOn } of hits) {
      const def = getDef(type);
      const key = type + '1';
      hardware.push({
        key, type,
        props: {},
        reqIds: reqsMentioning(requirements, def),
        rationale: `PRD 提及「${matchedOn}」→ 匹配组件 ${def.name}`,
      });
      byType[type] = [key];
    }
    if (!hardware.length) {
      ['button', 'led'].forEach(type => {
        hardware.push({ key: type + '1', type, props: {}, reqIds: [], rationale: '未识别到硬件关键词，给出最小可交互原型（按键+LED）' });
        byType[type] = [type + '1'];
      });
    }
    trace.push({
      stage: 'hardware',
      title: '硬件模块识别',
      decision: `识别出 ${hardware.length} 个硬件组件：${hardware.map(h => getDef(h.type).name).join('、')}`,
      reasons: hits.slice(0, 6).map(h => `「${h.matchedOn}」→ ${getDef(h.type).name}`),
      alternatives: [],
      confidence: hits.length ? 0.8 : 0.3,
    });

    /* 2. 架构方案推荐（充电宝场景） */
    let architecture = { schemeId: null, rationale: '', alternatives: [] };
    if (byType.battery) {
      const capMatch = prdText.match(/(\d{4,6})\s*mAh/i);
      const capacity = capMatch ? +capMatch[1] : 10000;
      const bidir = /双向/.test(prdText) && /快充|pd/i.test(prdText);
      const wantOled = !!byType.oled;
      const scheme = recommendArchitecture({ capacity, pd_support: bidir ? 'bidirectional' : 'sink', display: wantOled ? 'oled' : 'led' });
      const schemeId = Object.keys(ARCHITECTURES).find(k => ARCHITECTURES[k] === scheme);
      const other = Object.keys(ARCHITECTURES).find(k => k !== schemeId);
      architecture = {
        schemeId,
        rationale: `容量 ${capacity}mAh、${bidir ? '双向快充' : '单向 PD 输入'}、${wantOled ? '带 OLED 显示' : 'LED 电量指示'} → 推荐「${scheme.name}」`,
        alternatives: other ? [{
          option: ARCHITECTURES[other].name,
          whyNot: schemeId === 'powerbank_basic_10000'
            ? '旗舰方案（IP5389）成本更高，当前需求不需要双向大功率'
            : '基础方案（AW313A+HUSB238）无法满足双向快充/大容量需求',
        }] : [],
      };
      trace.push({
        stage: 'architecture',
        title: '芯片方案选型',
        decision: architecture.rationale,
        reasons: [
          `BOM 主控：${scheme.bom[0].name}（${scheme.bom[0].note}）`,
          `功率规格：输入 ${scheme.power.input} / 输出 ${scheme.power.output}`,
        ],
        alternatives: architecture.alternatives,
        confidence: 0.75,
      });
    }

    /* 3. 上位机 App */
    const platforms = scanPlatforms(prdText);
    let app = null;
    if (platforms.length) {
      const widgets = [];
      const roleKey = {};
      const gaugeSpec = {
        temp: { title: '温度', unit: '°C', max: 80 },
        humidity: { title: '湿度', unit: '%', max: 100 },
        light: { title: '光照', unit: 'lux', max: 2000 },
      };
      if (byType.battery) {
        widgets.push({ key: 'w_soc', type: 'app_gauge', props: { title: '剩余电量', min: 0, max: 100, unit: '%' }, reqIds: [], rationale: '有电池组 → 镜像 SOC 仪表盘' });
        roleKey.gauge_battery = 'w_soc';
      }
      for (const t of ['temp', 'humidity', 'light']) {
        if (byType[t]) {
          const gs = gaugeSpec[t];
          widgets.push({ key: 'w_' + t, type: 'app_gauge', props: { title: gs.title, min: 0, max: gs.max, unit: gs.unit }, reqIds: [], rationale: `有${gs.title}传感器 → 镜像仪表盘` });
          roleKey['gauge_' + t] = 'w_' + t;
        }
      }
      widgets.push({ key: 'w_status', type: 'app_status', props: { title: '工作状态' }, reqIds: [], rationale: '通用状态卡片' });
      roleKey.status = 'w_status';
      if (byType.led || byType.relay || byType.motor || byType.battery) {
        widgets.push({ key: 'w_toggle', type: 'app_toggle', props: { label: byType.battery ? '远程输出' : '远程开关' }, reqIds: [], rationale: '有可控硬件 → 远程开关' });
        roleKey.toggle = 'w_toggle';
      }
      widgets.push({ key: 'w_log', type: 'app_log', props: { title: byType.battery ? '安全告警' : '设备事件' }, reqIds: [], rationale: '事件/告警日志（安全类需求的可视化出口）' });
      roleKey.log = 'w_log';

      app = { platform: platforms[0], widgets, _roleKey: roleKey };
      trace.push({
        stage: 'app',
        title: '上位机界面生成',
        decision: `生成 ${platforms[0].toUpperCase()} App：${widgets.length} 个控件`,
        reasons: widgets.map(w => w.rationale),
        alternatives: platforms.length > 1 ? platforms.slice(1).map(p => ({ option: p, whyNot: '同一交互逻辑可复制到该平台，先生成主平台' })) : [],
        confidence: 0.7,
      });
    }

    /* 4. 联动规则推断 */
    const bindings = [];
    const B = (from, event, to, action, extra = {}, rationale = '') =>
      bindings.push({ from, event, to, action, ...extra, rationale });
    const first = t => (byType[t] || [])[0];
    const rk = r => app?._roleKey?.[r];

    const led = first('led'), buzzer = first('buzzer'), relay = first('relay'), motor = first('motor');
    const display = first('oled') || first('lcd');
    const battery = first('battery'), usbC = first('usb_c'), usbA = first('usb_a');
    const temp = first('temp'), powerLed = first('power_led'), button = first('button');

    // —— 充电宝场景规则包（含新国标安全逻辑）——
    if (battery && usbC) {
      B(usbC, 'plugIn', battery, 'charge', {}, 'USB-C 插入 → 开始充电');
      if (led) { B(usbC, 'plugIn', led, 'setColor', { arg: '#fb923c' }, '充电状态灯 → 橙色'); B(usbC, 'plugIn', led, 'on'); }
      if (display) B(usbC, 'plugIn', display, 'setText', { transform: 'CHARGING' }, 'OLED 显示充电状态');
      if (rk('status')) B(usbC, 'plugIn', rk('status'), 'set', { transform: '充电中' }, 'App 同步充电状态');
      if (rk('log')) B(usbC, 'plugIn', rk('log'), 'push', { transform: '⚡ USB-C接入，开始充电' });
      B(usbC, 'plugOut', battery, 'stop', {}, '拔出停止充电');
      if (led) B(usbC, 'plugOut', led, 'off');
      if (display) B(usbC, 'plugOut', display, 'setText', { transform: 'STANDBY' });
      if (rk('status')) B(usbC, 'plugOut', rk('status'), 'set', { transform: '待机' });
    }
    if (battery && usbA) {
      B(usbA, 'plugIn', battery, 'discharge', {}, 'USB-A 接负载 → 放电');
      if (led) { B(usbA, 'plugIn', led, 'setColor', { arg: '#00d9ff' }, '放电状态灯 → 青色'); B(usbA, 'plugIn', led, 'on'); }
      if (rk('status')) B(usbA, 'plugIn', rk('status'), 'set', { transform: '输出中' });
      if (rk('log')) B(usbA, 'plugIn', rk('log'), 'push', { transform: '🔋 USB-A接入负载，开始放电' });
      B(usbA, 'plugOut', battery, 'stop');
      if (led) B(usbA, 'plugOut', led, 'off');
      if (rk('status')) B(usbA, 'plugOut', rk('status'), 'set', { transform: '待机' });
    }
    if (battery) {
      if (powerLed) B(battery, 'levelChange', powerLed, 'setLevel', {}, 'SOC → 4格电量灯');
      if (rk('gauge_battery')) B(battery, 'levelChange', rk('gauge_battery'), 'set', {}, 'SOC → App 仪表盘');
      if (display) B(battery, 'levelChange', display, 'setLine2', { transform: 'SOC {v}%' });
      // 过充保护
      if (buzzer) B(battery, 'full', buzzer, 'beep', {}, '充满提示（过充保护）');
      if (led) { B(battery, 'full', led, 'setColor', { arg: '#10b981' }, '满电状态灯 → 绿色'); B(battery, 'full', led, 'on'); }
      if (display) B(battery, 'full', display, 'setText', { transform: 'FULL' });
      if (rk('status')) B(battery, 'full', rk('status'), 'set', { transform: '已充满' });
      if (rk('log')) B(battery, 'full', rk('log'), 'push', { transform: '✓ 已充满100%，停止充电（过充保护）' });
      // 过放保护
      if (buzzer) B(battery, 'low', buzzer, 'beep', {}, '低电告警（过放保护）');
      if (rk('log')) B(battery, 'low', rk('log'), 'push', { transform: '⚠ 电量低于20%（过放保护）' });
    }
    // 过温保护（新国标核心）
    if (temp) {
      if (rk('gauge_temp')) B(temp, 'change', rk('gauge_temp'), 'set', {}, '温度 → App 仪表盘');
      if (battery) {
        B(temp, 'change', battery, 'stop', { condition: '>45' }, '过温保护：>45℃ 切断充放电');
        if (buzzer) B(temp, 'change', buzzer, 'beep', { condition: '>45' }, '过温蜂鸣告警');
        if (led) { B(temp, 'change', led, 'setColor', { arg: '#ef4444', condition: '>45' }, '过温状态灯 → 红色'); B(temp, 'change', led, 'on', { condition: '>45' }); }
        if (display) B(temp, 'change', display, 'setText', { transform: 'OVERHEAT!', condition: '>45' });
        if (rk('status')) B(temp, 'change', rk('status'), 'set', { transform: '过温保护', condition: '>45' });
        if (rk('log')) B(temp, 'change', rk('log'), 'push', { transform: '🔥 电池过温(>45℃)，已切断输出', condition: '>45' });
      } else if (display) {
        B(temp, 'change', display, 'setText', { transform: '温度:{v}C' }, '温度本地显示');
      }
    }
    // 通用外设规则
    if (button) {
      const target = led || relay || motor;
      if (target && !battery) B(button, 'click', target, 'toggle', {}, '按键 → 切换执行器');
      if (buzzer) B(button, 'click', buzzer, 'beep', {}, '按键提示音');
      if (rk('log')) B(button, 'click', rk('log'), 'push', { transform: battery ? '🔍 查询电量' : '按键被按下' });
    }
    for (const m of byType.motion || []) {
      if (buzzer) B(m, 'detected', buzzer, 'beep', {}, '人体检测 → 告警');
      if (led) B(m, 'detected', led, 'on');
      if (display) B(m, 'detected', display, 'setText', { transform: '检测到运动!' });
      if (rk('log')) B(m, 'detected', rk('log'), 'push', { transform: '运动告警' });
    }
    for (const t of ['humidity', 'light']) {
      const s = first(t);
      if (!s) continue;
      if (display) B(s, 'change', display, 'setText', { transform: (t === 'humidity' ? '湿度:{v}%' : '光照:{v}lux') });
      if (rk('gauge_' + t)) B(s, 'change', rk('gauge_' + t), 'set');
    }
    // 远程控制
    if (rk('toggle')) {
      if (battery) {
        B(rk('toggle'), 'change', battery, 'discharge', { condition: '==1' }, 'App 远程启用输出');
        B(rk('toggle'), 'change', battery, 'stop', { condition: '==0' }, 'App 远程停止输出');
      } else {
        const target = relay || led || motor;
        if (target) B(rk('toggle'), 'change', target, 'set', {}, 'App 远程开关硬件');
      }
      if (rk('log')) B(rk('toggle'), 'change', rk('log'), 'push', { transform: '>0?📱 远程启用输出:📱 远程停止输出' });
    }

    const safetyCount = bindings.filter(b => b.condition).length;
    trace.push({
      stage: 'logic',
      title: '联动规则推断',
      decision: `生成 ${bindings.length} 条联动规则（其中 ${safetyCount} 条为条件保护规则）`,
      reasons: [
        battery ? '识别为电源类产品 → 套用充电宝规则包（充电/放电/过充/过放/过温）' : '通用外设联动（按键/传感器/显示）',
        temp && battery ? '新国标 GB 4943.1 要求过温保护 → 生成 >45℃ 条件切断规则' : null,
      ].filter(Boolean),
      alternatives: [],
      confidence: 0.7,
    });

    if (app) delete app._roleKey;
    const nameMatch = prdText.match(/^#\s*(.+?)(?:PRD|需求|$)/m);
    return {
      projectName: nameMatch ? nameMatch[1].trim().replace(/[（(].*$/, '') : '硬件原型',
      requirements,
      architecture,
      hardware,
      app,
      bindings,
      trace,
    };
  },
};
