/* ============================================================
 * domain/components.js — 元器件/控件目录（Component Catalog）
 *
 * 每个组件是一个自包含插件：
 *   meta     — 检索元数据（别名/标签/描述）。规则生成器靠它匹配 PRD；
 *              未来 Embedding 向量化时，meta 就是被向量化的语料（见 library-index.js）
 *   defaultProps / defaultState — 设计属性 与 运行时状态 分离
 *   events / actions — 仿真行为契约。action(ctx, value)，ctx 见下
 *   render(entity, state) — 视图（返回 HTML，复用 styles.css 既有类名）
 *
 * action ctx: { entity, state, emit(event, payload), rerender() }
 * 组件不允许直接触碰全局对象 —— 这是组件能被单独导出/测试/替换的前提。
 * ============================================================ */

export function esc(s) {
  return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/* ---------- 硬件组件 ---------- */
const HARDWARE = {
  button: {
    kind: 'hardware', category: 'peripheral', icon: '⏺', name: '按键',
    meta: {
      desc: 'GPIO 输入，短按/长按触发',
      aliases: ['按键', '按钮', 'key', 'button', '开关键', '轻触开关'],
      tags: ['input', 'gpio'],
    },
    size: { w: 88, h: 92 },
    defaultProps: { pin: 'GPIO0', mode: '上拉输入', label: 'KEY' },
    defaultState: { pressed: false },
    events: ['press', 'release', 'click'],
    actions: {},
    render(e, s) {
      return `
        <div class="hw-label">${esc(e.props.label || '按键')}</div>
        <button class="hw-button ${s.pressed ? 'pressed' : ''}"
                data-emit-down="press" data-emit-up="release" data-emit-click="click">
          <span class="hw-button-cap"></span>
        </button>
        <div class="hw-pin">${esc(e.props.pin)}</div>`;
    },
  },
  led: {
    kind: 'hardware', category: 'peripheral', icon: '◉', name: 'LED',
    meta: {
      desc: 'GPIO 输出指示灯，可控颜色',
      aliases: ['led', '指示灯', '状态灯', '信号灯', '灯'],
      tags: ['output', 'gpio', 'indicator'],
    },
    size: { w: 80, h: 92 },
    defaultProps: { pin: 'GPIO2', color: '#00ff88' },
    defaultState: { on: false },
    events: [],
    actions: {
      on: c => c.state.on = true,
      off: c => c.state.on = false,
      toggle: c => c.state.on = !c.state.on,
      set: (c, v) => c.state.on = !!v,
      setColor: (c, v) => c.state.color = v,
    },
    render(e, s) {
      const color = s.color || e.props.color || '#00ff88';
      return `
        <div class="hw-label">LED</div>
        <div class="hw-led ${s.on ? 'on' : ''}" style="--led-color:${esc(color)}"></div>
        <div class="hw-pin">${esc(e.props.pin)}</div>`;
    },
  },
  buzzer: {
    kind: 'hardware', category: 'peripheral', icon: '♪', name: '蜂鸣器',
    meta: {
      desc: 'PWM 驱动提示音/告警音',
      aliases: ['蜂鸣器', 'buzzer', '提示音', '告警音', '响铃', '报警声', '鸣叫'],
      tags: ['output', 'pwm', 'alert'],
    },
    size: { w: 88, h: 92 },
    defaultProps: { pin: 'GPIO4', freq: 2000 },
    defaultState: { active: false },
    events: [],
    actions: {
      on: c => c.state.active = true,
      off: c => c.state.active = false,
      beep: c => {
        c.state.active = true;
        clearTimeout(c.state._t);
        c.state._t = setTimeout(() => { c.state.active = false; c.rerender(); }, 600);
      },
    },
    render(e, s) {
      return `
        <div class="hw-label">蜂鸣器</div>
        <div class="hw-buzzer ${s.active ? 'active' : ''}">
          <span class="bz-core">♪</span>
          <span class="bz-wave"></span><span class="bz-wave"></span><span class="bz-wave"></span>
        </div>
        <div class="hw-pin">${esc(e.props.pin)}</div>`;
    },
  },
  motor: {
    kind: 'hardware', category: 'peripheral', icon: '⚙', name: '电机',
    meta: {
      desc: 'PWM 调速电机/风扇/水泵',
      aliases: ['电机', '马达', 'motor', '风扇', '水泵'],
      tags: ['output', 'pwm', 'actuator'],
    },
    size: { w: 88, h: 92 },
    defaultProps: { pin: 'GPIO5' },
    defaultState: { running: false, speed: 0 },
    events: [],
    actions: {
      start: c => { c.state.running = true; c.state.speed = c.state.speed || 60; },
      stop: c => c.state.running = false,
      toggle: c => { c.state.running = !c.state.running; if (c.state.running && !c.state.speed) c.state.speed = 60; },
      setSpeed: (c, v) => { c.state.speed = +v; c.state.running = +v > 0; },
    },
    render(e, s) {
      return `
        <div class="hw-label">电机</div>
        <div class="hw-motor ${s.running ? 'running' : ''}"
             style="--spin:${Math.max(0.2, 2 - (s.speed / 100) * 1.8)}s">⚙</div>
        <div class="hw-pin">${s.running ? s.speed + '%' : 'OFF'}</div>`;
    },
  },
  relay: {
    kind: 'hardware', category: 'peripheral', icon: '⎍', name: '继电器',
    meta: {
      desc: '开关量负载控制',
      aliases: ['继电器', 'relay'],
      tags: ['output', 'switch'],
    },
    size: { w: 88, h: 92 },
    defaultProps: { pin: 'GPIO12' },
    defaultState: { closed: false },
    events: ['switch'],
    actions: {
      on: c => { c.state.closed = true; c.emit('switch', true); },
      off: c => { c.state.closed = false; c.emit('switch', false); },
      toggle: c => { c.state.closed = !c.state.closed; c.emit('switch', c.state.closed); },
      set: (c, v) => { c.state.closed = !!v; c.emit('switch', c.state.closed); },
    },
    render(e, s) {
      return `
        <div class="hw-label">继电器</div>
        <div class="hw-relay ${s.closed ? 'closed' : ''}">
          <span class="relay-state">${s.closed ? 'ON' : 'OFF'}</span>
        </div>
        <div class="hw-pin">${esc(e.props.pin)}</div>`;
    },
  },
  temp: {
    kind: 'hardware', category: 'sensor', icon: '🌡', name: '温度传感器',
    meta: {
      desc: 'NTC/I2C 温度采集，过温保护常用',
      aliases: ['温度', 'temperature', 'temp', 'ntc', '测温', '过温'],
      tags: ['sensor', 'adc', 'i2c', 'safety'],
    },
    size: { w: 120, h: 110 },
    defaultProps: { iface: 'I2C', addr: '0x48', unit: '°C' },
    defaultState: { value: 25 },
    events: ['change'],
    actions: { set: (c, v) => c.state.value = +v },
    sliderRange: { min: -10, max: 60, step: 0.5 },
    render(e, s) {
      return `
        <div class="hw-label">温度</div>
        <div class="hw-sensor-value">${(+s.value).toFixed(1)}<small>${esc(e.props.unit)}</small></div>
        <input type="range" class="hw-slider" min="-10" max="60" step="0.5"
               value="${s.value}" data-emit-input="change">
        <div class="hw-pin">${esc(e.props.iface)} ${esc(e.props.addr)}</div>`;
    },
  },
  humidity: {
    kind: 'hardware', category: 'sensor', icon: '💧', name: '湿度传感器',
    meta: {
      desc: 'I2C 湿度采集',
      aliases: ['湿度', 'humidity', '湿敏'],
      tags: ['sensor', 'i2c'],
    },
    size: { w: 120, h: 110 },
    defaultProps: { iface: 'I2C', addr: '0x40', unit: '%' },
    defaultState: { value: 50 },
    events: ['change'],
    actions: { set: (c, v) => c.state.value = +v },
    render(e, s) {
      return `
        <div class="hw-label">湿度</div>
        <div class="hw-sensor-value">${(+s.value).toFixed(0)}<small>${esc(e.props.unit)}</small></div>
        <input type="range" class="hw-slider" min="0" max="100" step="1"
               value="${s.value}" data-emit-input="change">
        <div class="hw-pin">${esc(e.props.iface)} ${esc(e.props.addr)}</div>`;
    },
  },
  light: {
    kind: 'hardware', category: 'sensor', icon: '☀', name: '光照传感器',
    meta: {
      desc: 'ADC/I2C 环境光采集',
      aliases: ['光照', '光强', '照度', '环境光', 'light sensor', '光敏'],
      tags: ['sensor', 'adc'],
    },
    size: { w: 120, h: 110 },
    defaultProps: { iface: 'ADC', pin: 'GPIO34', unit: 'lux' },
    defaultState: { value: 500 },
    events: ['change'],
    actions: { set: (c, v) => c.state.value = +v },
    render(e, s) {
      return `
        <div class="hw-label">光照</div>
        <div class="hw-sensor-value">${(+s.value).toFixed(0)}<small>${esc(e.props.unit)}</small></div>
        <input type="range" class="hw-slider" min="0" max="2000" step="10"
               value="${s.value}" data-emit-input="change">
        <div class="hw-pin">${esc(e.props.iface)}</div>`;
    },
  },
  motion: {
    kind: 'hardware', category: 'sensor', icon: '↯', name: '运动传感器',
    meta: {
      desc: 'PIR 人体红外检测',
      aliases: ['运动', '人体', '红外', 'pir', '移动侦测', '人体感应'],
      tags: ['sensor', 'gpio', 'security'],
    },
    size: { w: 100, h: 100 },
    defaultProps: { pin: 'GPIO13' },
    defaultState: { detected: false },
    events: ['detected'],
    actions: {},
    render(e, s) {
      return `
        <div class="hw-label">PIR运动</div>
        <button class="hw-pir ${s.detected ? 'detected' : ''}" data-emit-pulse="detected">↯</button>
        <div class="hw-pin">触发检测</div>`;
    },
  },
  oled: {
    kind: 'hardware', category: 'display', icon: '▭', name: 'OLED屏',
    meta: {
      desc: 'I2C 128×64 单色屏（SSD1306）',
      aliases: ['oled', '显示屏', '屏幕', '液晶屏(小)'],
      tags: ['display', 'i2c'],
    },
    size: { w: 180, h: 120 },
    defaultProps: { iface: 'I2C', addr: '0x3C', res: '128x64' },
    defaultState: { text: 'READY', line2: '' },
    events: [],
    actions: {
      setText: (c, v) => c.state.text = String(v),
      setLine2: (c, v) => c.state.line2 = String(v),
      clear: c => { c.state.text = ''; c.state.line2 = ''; },
    },
    render(e, s) {
      return `
        <div class="hw-label">OLED</div>
        <div class="hw-oled">
          <div class="oled-text">${esc(s.text)}</div>
          <div class="oled-line2">${esc(s.line2 || '')}</div>
        </div>
        <div class="hw-pin">${esc(e.props.addr)}</div>`;
    },
  },
  lcd: {
    kind: 'hardware', category: 'display', icon: '▬', name: 'LCD屏',
    meta: {
      desc: 'SPI 彩色液晶屏',
      aliases: ['lcd', '彩屏', '液晶', 'tft'],
      tags: ['display', 'spi'],
    },
    size: { w: 200, h: 150 },
    defaultProps: { iface: 'SPI', res: '240x320' },
    defaultState: { text: 'HELLO', color: '#00d9ff' },
    events: [],
    actions: {
      setText: (c, v) => c.state.text = String(v),
      setColor: (c, v) => c.state.color = v,
      clear: c => c.state.text = '',
    },
    render(e, s) {
      return `
        <div class="hw-label">LCD</div>
        <div class="hw-lcd" style="--lcd-color:${esc(s.color)}">
          <div class="lcd-text">${esc(s.text)}</div>
        </div>
        <div class="hw-pin">${esc(e.props.res)}</div>`;
    },
  },
  seg7: {
    kind: 'hardware', category: 'display', icon: '⚏', name: '数码管',
    meta: {
      desc: '4 位七段数码管',
      aliases: ['数码管', '七段', 'seg'],
      tags: ['display', 'gpio'],
    },
    size: { w: 140, h: 92 },
    defaultProps: { pin: 'GPIO16' },
    defaultState: { value: '0000' },
    events: [],
    actions: {
      setValue: (c, v) => c.state.value = String(v).slice(0, 4).padStart(4, '0'),
      clear: c => c.state.value = '0000',
    },
    render(e, s) {
      const digits = String(s.value).slice(0, 4).padStart(4, '0');
      return `
        <div class="hw-label">数码管</div>
        <div class="hw-seg7">${[...digits].map(n => `<span class="seg-digit">${esc(n)}</span>`).join('')}</div>
        <div class="hw-pin">${esc(e.props.pin)}</div>`;
    },
  },

  /* ---- 电源/充电（新国标充电宝场景） ---- */
  battery: {
    kind: 'hardware', category: 'power', icon: '🔋', name: '电池组',
    meta: {
      desc: 'BMS 电池组，SOC 监测/充放电',
      aliases: ['电池', '电芯', 'bms', '锂电', '移动电源', '电池组'],
      tags: ['power', 'battery', 'safety'],
      realParts: ['18650', '21700', 'CW2015'],
    },
    size: { w: 158, h: 124 },
    defaultProps: { capacity: '10000mAh', cells: '2S锂电', label: '电池' },
    defaultState: { soc: 60, charging: false, discharging: false },
    events: ['levelChange', 'low', 'full'],
    actions: {
      charge: c => {
        if (c.state.soc >= 100) { c.emit('full', 100); return; }
        c.state.charging = true; c.state.discharging = false; c.state._low = false;
        clearInterval(c.state._t);
        c.state._t = setInterval(() => {
          c.state.soc = Math.min(100, c.state.soc + 4);
          c.rerender();
          c.emit('levelChange', Math.round(c.state.soc));
          if (c.state.soc >= 100) {
            clearInterval(c.state._t); c.state.charging = false;
            c.rerender(); c.emit('full', 100);
          }
        }, 650);
      },
      discharge: c => {
        if (c.state.soc <= 0) return;
        c.state.discharging = true; c.state.charging = false;
        clearInterval(c.state._t);
        c.state._t = setInterval(() => {
          c.state.soc = Math.max(0, c.state.soc - 4);
          c.rerender();
          c.emit('levelChange', Math.round(c.state.soc));
          if (c.state.soc < 20 && !c.state._low) { c.state._low = true; c.emit('low', Math.round(c.state.soc)); }
          if (c.state.soc >= 20) c.state._low = false;
          if (c.state.soc <= 0) { clearInterval(c.state._t); c.state.discharging = false; c.rerender(); }
        }, 650);
      },
      stop: c => { clearInterval(c.state._t); c.state.charging = false; c.state.discharging = false; },
      set: (c, v) => c.state.soc = Math.max(0, Math.min(100, +v)),
    },
    render(e, s) {
      const soc = Math.round(s.soc);
      const color = soc > 50 ? '#10b981' : soc > 20 ? '#fbbf24' : '#ef4444';
      const cls = s.charging ? 'charging' : s.discharging ? 'discharging' : '';
      return `
        <div class="hw-label">${esc(e.props.label || '电池')} · ${esc(e.props.capacity || '')}</div>
        <div class="battery ${cls}">
          <div class="battery-body">
            <div class="battery-fill" style="width:${soc}%;background:${color}"></div>
            <div class="battery-pct">${soc}%</div>
            ${s.charging ? '<div class="battery-bolt">⚡</div>' : ''}
            ${s.discharging ? '<div class="battery-bolt out">▼</div>' : ''}
          </div>
          <div class="battery-cap"></div>
        </div>
        <input type="range" class="hw-slider" min="0" max="100" step="1" value="${soc}"
               data-emit-input="levelChange" data-state-key="soc">`;
    },
  },
  usb_c: {
    kind: 'hardware', category: 'power', icon: '🔌', name: 'USB-C口',
    meta: {
      desc: 'Type-C PD 输入/输出接口',
      aliases: ['usb-c', 'type-c', 'typec', 'pd快充', 'pd输入', 'pd接口'],
      tags: ['power', 'connector', 'pd'],
      realParts: ['HUSB238'],
    },
    size: { w: 110, h: 100 },
    defaultProps: { power: '65W', role: '输入(充电)', label: 'Type-C' },
    defaultState: { plugged: false },
    events: ['plugIn', 'plugOut'],
    actions: {
      plug: c => { c.state.plugged = true; c.emit('plugIn', true); },
      unplug: c => { c.state.plugged = false; c.emit('plugOut', false); },
    },
    render(e, s) {
      return `
        <div class="hw-label">${esc(e.props.label || 'Type-C')}</div>
        <button class="usb-port usb-c ${s.plugged ? 'plugged' : ''}" data-emit-plug="1" title="点击插拔">
          <span class="usb-slot"></span>
        </button>
        <div class="usb-meta">${esc(e.props.power || '')} <span class="usb-mode ${s.plugged ? 'on' : ''}">${s.plugged ? '● 已连接' : '○ 未接'}</span></div>`;
    },
  },
  usb_a: {
    kind: 'hardware', category: 'power', icon: '🔋', name: 'USB-A口',
    meta: {
      desc: 'USB-A 输出（放电）接口',
      aliases: ['usb-a', 'usba', 'usb输出'],
      tags: ['power', 'connector'],
    },
    size: { w: 110, h: 100 },
    defaultProps: { power: '5V/2.4A', label: 'USB-A' },
    defaultState: { plugged: false },
    events: ['plugIn', 'plugOut'],
    actions: {
      plug: c => { c.state.plugged = true; c.emit('plugIn', true); },
      unplug: c => { c.state.plugged = false; c.emit('plugOut', false); },
    },
    render(e, s) {
      return `
        <div class="hw-label">${esc(e.props.label || 'USB-A')}</div>
        <button class="usb-port usb-a ${s.plugged ? 'plugged' : ''}" data-emit-plug="1" title="点击插拔负载">
          <span class="usb-slot-a"></span>
        </button>
        <div class="usb-meta">${esc(e.props.power || '')} <span class="usb-mode ${s.plugged ? 'on' : ''}">${s.plugged ? '● 带载' : '○ 空载'}</span></div>`;
    },
  },
  power_led: {
    kind: 'hardware', category: 'power', icon: '▰', name: '电量指示灯',
    meta: {
      desc: '4 格电量 LED 指示',
      aliases: ['电量指示', '电量灯', '电量显示', '4格灯'],
      tags: ['power', 'indicator'],
      realParts: ['LED_BAR_4'],
    },
    size: { w: 124, h: 84 },
    defaultProps: { label: '电量' },
    defaultState: { level: 60 },
    events: [],
    actions: {
      setLevel: (c, v) => c.state.level = Math.max(0, Math.min(100, +v)),
      set: (c, v) => c.state.level = Math.max(0, Math.min(100, +v)),
    },
    render(e, s) {
      const lv = Math.round(s.level || 0);
      const bars = Math.max(0, Math.min(4, Math.ceil(lv / 25)));
      let dots = '';
      for (let i = 0; i < 4; i++) {
        const on = i < bars;
        const cl = on ? (bars <= 1 ? 'on low' : bars === 2 ? 'on mid' : 'on') : '';
        dots += `<span class="pl-bar ${cl}"></span>`;
      }
      return `<div class="hw-label">${esc(e.props.label || '电量')}</div><div class="power-led">${dots}</div><div class="hw-pin">${lv}%</div>`;
    },
  },

  /* ---- 真实芯片组件 ---- */
  chip_mcu: {
    kind: 'hardware', category: 'chip', icon: '⬛', name: '主控芯片',
    meta: {
      desc: '主控 SOC（AW313A/IP5328/IP5389 可选型）',
      aliases: ['主控', 'mcu', 'soc', '单片机', '主控芯片'],
      tags: ['chip', 'mcu'],
      realParts: ['AW313A', 'IP5328', 'IP5389'],
    },
    size: { w: 160, h: 120 },
    defaultProps: { model: 'AW313A', vendor: 'JIELI', package: 'QFN48' },
    defaultState: { status: 'idle' },
    events: ['ready'],
    actions: {
      setModel: (c, v) => c.state.model = v,
      powerOn: c => c.state.status = 'running',
      powerOff: c => c.state.status = 'idle',
    },
    render(e, s) {
      const statusColor = s.status === 'running' ? '#10b981' : '#6b7280';
      return `
        <div class="hw-label">${esc(e.props.model || 'MCU')}</div>
        <div class="hw-chip" style="border-color: ${statusColor}">
          <div class="chip-body">
            <div class="chip-pins chip-pins-left"></div>
            <div class="chip-pins chip-pins-right"></div>
            <div class="chip-label">${esc(e.props.model || 'MCU')}</div>
            <div class="chip-status">${s.status === 'running' ? '●' : '○'}</div>
          </div>
        </div>
        <div class="hw-pin">${esc(e.props.vendor)} ${esc(e.props.package)}</div>`;
    },
  },
  chip_pd: {
    kind: 'hardware', category: 'chip', icon: '⬛', name: 'PD协商芯片',
    meta: {
      desc: 'USB-C PD 电压协商（HUSB238）',
      aliases: ['pd协商', 'pd芯片', '快充协议', 'husb238'],
      tags: ['chip', 'pd'],
      realParts: ['HUSB238'],
    },
    size: { w: 140, h: 100 },
    defaultProps: { model: 'HUSB238', addr: '0x08' },
    defaultState: { voltage: 5, negotiated: false },
    events: ['negotiate', 'voltage_change'],
    actions: {
      negotiate: (c, v) => { c.state.voltage = +v || 9; c.state.negotiated = true; c.emit('voltage_change', c.state.voltage); },
      reset: c => { c.state.voltage = 5; c.state.negotiated = false; },
    },
    render(e, s) {
      return `
        <div class="hw-label">${esc(e.props.model)}</div>
        <div class="hw-chip hw-chip-small" style="border-color: ${s.negotiated ? '#8b5cf6' : '#6b7280'}">
          <div class="chip-body">
            <div class="chip-label">PD</div>
            <div class="chip-value">${s.voltage}V</div>
          </div>
        </div>
        <div class="hw-pin">I2C: ${esc(e.props.addr)}</div>`;
    },
  },
  chip_gauge: {
    kind: 'hardware', category: 'chip', icon: '⬛', name: '电量计',
    meta: {
      desc: 'I2C 电量计芯片（CW2015）',
      aliases: ['电量计', 'fuel gauge', 'cw2015', '库仑计'],
      tags: ['chip', 'gauge'],
      realParts: ['CW2015'],
    },
    size: { w: 140, h: 100 },
    defaultProps: { model: 'CW2015', addr: '0x62' },
    defaultState: { soc: 100, voltage: 4200 },
    events: ['soc_change'],
    actions: {
      updateSOC: (c, v) => { c.state.soc = Math.max(0, Math.min(100, +v)); c.emit('soc_change', c.state.soc); },
      updateVoltage: (c, v) => c.state.voltage = +v,
    },
    render(e, s) {
      const socColor = s.soc > 20 ? '#10b981' : '#ef4444';
      return `
        <div class="hw-label">${esc(e.props.model)}</div>
        <div class="hw-chip hw-chip-small" style="border-color: ${socColor}">
          <div class="chip-body">
            <div class="chip-label">电量计</div>
            <div class="chip-value">${s.soc}%</div>
            <div class="chip-voltage">${s.voltage}mV</div>
          </div>
        </div>
        <div class="hw-pin">I2C: ${esc(e.props.addr)}</div>`;
    },
  },
};

/* ---------- 手机 App 控件 ---------- */
const APP_WIDGETS = {
  app_status: {
    kind: 'app', category: 'app', icon: '▦', name: '状态卡片',
    meta: { desc: '显示文字/数值状态', aliases: ['状态', '状态卡'], tags: ['app', 'display'] },
    defaultProps: { title: '状态', unit: '' },
    defaultState: { value: '--' },
    events: [],
    actions: { set: (c, v) => c.state.value = v, setText: (c, v) => c.state.value = v },
    render(e, s) {
      return `
        <div class="app-card">
          <div class="app-card-title">${esc(e.props.title)}</div>
          <div class="app-card-value">${esc(s.value)}<small>${esc(e.props.unit || '')}</small></div>
        </div>`;
    },
  },
  app_button: {
    kind: 'app', category: 'app', icon: '⬚', name: '控制按钮',
    meta: { desc: '点击下发指令', aliases: ['按钮', '操作按钮'], tags: ['app', 'input'] },
    defaultProps: { label: '执行' },
    defaultState: {},
    events: ['tap'],
    actions: {},
    render(e) {
      return `<button class="app-btn" data-emit-click="tap">${esc(e.props.label)}</button>`;
    },
  },
  app_toggle: {
    kind: 'app', category: 'app', icon: '⊜', name: '开关',
    meta: { desc: '远程开关控制', aliases: ['开关', '远程开关', 'toggle'], tags: ['app', 'input'] },
    defaultProps: { label: '开关' },
    defaultState: { on: false },
    events: ['change', 'on', 'off'],
    actions: { set: (c, v) => c.state.on = !!v, toggle: c => c.state.on = !c.state.on },
    render(e, s) {
      return `
        <div class="app-toggle-row">
          <span>${esc(e.props.label)}</span>
          <button class="app-toggle ${s.on ? 'on' : ''}" data-emit-toggle="change">
            <span class="app-toggle-knob"></span>
          </button>
        </div>`;
    },
  },
  app_gauge: {
    kind: 'app', category: 'app', icon: '◎', name: '仪表盘',
    meta: { desc: '环形仪表显示数值', aliases: ['仪表盘', '仪表', 'gauge'], tags: ['app', 'display'] },
    defaultProps: { title: '数值', min: 0, max: 100, unit: '' },
    defaultState: { value: 0 },
    events: [],
    actions: { set: (c, v) => c.state.value = +v },
    render(e, s) {
      const min = +e.props.min, max = +e.props.max;
      const pct = Math.max(0, Math.min(1, ((+s.value) - min) / (max - min || 1)));
      const deg = Math.round(pct * 360);
      return `
        <div class="app-gauge">
          <div class="gauge-ring" style="--deg:${deg}deg">
            <div class="gauge-center">
              <span class="gauge-val">${(+s.value).toFixed(0)}</span>
              <span class="gauge-unit">${esc(e.props.unit || '')}</span>
            </div>
          </div>
          <div class="gauge-title">${esc(e.props.title)}</div>
        </div>`;
    },
  },
  app_log: {
    kind: 'app', category: 'app', icon: '☰', name: '事件日志',
    meta: { desc: '滚动事件/告警日志', aliases: ['日志', '告警日志', '事件记录'], tags: ['app', 'display'] },
    defaultProps: { title: '事件' },
    defaultState: { lines: [] },
    events: [],
    actions: {
      push: (c, v) => c.state.lines = [...(c.state.lines || []), String(v)].slice(-6),
      clear: c => c.state.lines = [],
    },
    render(e, s) {
      const lines = s.lines || [];
      return `
        <div class="app-log">
          <div class="app-log-title">${esc(e.props.title)}</div>
          <div class="app-log-body">
            ${lines.length ? lines.map(l => `<div class="app-log-line">› ${esc(l)}</div>`).join('') : '<div class="app-log-empty">暂无事件</div>'}
          </div>
        </div>`;
    },
  },
};

/* ---------- 上位机平台 ---------- */
export const PLATFORMS = {
  ios: { icon: '📱', name: 'iOS 应用', desc: 'BLE/WiFi', style: 'ios', aliases: ['ios', '苹果', 'iphone'] },
  android: { icon: '📲', name: 'Android 应用', desc: 'BLE/WiFi', style: 'android', aliases: ['android', '安卓'] },
  miniapp: { icon: '◫', name: '微信小程序', desc: '网络API', style: 'miniapp', aliases: ['小程序', '微信', 'wechat'] },
};

export const CATALOG = { ...HARDWARE, ...APP_WIDGETS };

export function getDef(type) { return CATALOG[type] || null; }
export function isAppWidget(type) { return CATALOG[type]?.kind === 'app'; }
export function isPlatform(type) { return !!PLATFORMS[type]; }

/** 左侧组件库分组 */
export const LIBRARY_GROUPS = [
  { id: 'peripheral', title: '外设模块', types: ['button', 'led', 'buzzer', 'motor', 'relay'] },
  { id: 'sensor', title: '传感器', types: ['temp', 'humidity', 'light', 'motion'] },
  { id: 'display', title: '显示设备', types: ['oled', 'lcd', 'seg7'] },
  { id: 'power', title: '电源/充电', types: ['battery', 'usb_c', 'usb_a', 'power_led'] },
  { id: 'chip', title: '真实芯片', types: ['chip_mcu', 'chip_pd', 'chip_gauge'] },
  { id: 'app', title: 'APP控件', types: ['app_status', 'app_button', 'app_toggle', 'app_gauge', 'app_log'] },
  { id: 'host', title: '上位机', types: ['ios', 'android', 'miniapp'] },
];
