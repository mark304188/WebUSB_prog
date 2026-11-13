import { ProgrammerApp } from './core.js';
import { CH552_CONST } from '../constants.js';

// Device mode selection, WebUSB connect/disconnect and EP0 diagnostics.
Object.assign(ProgrammerApp.prototype, {
  setDriverMode(mode) {
    if (this.connected) this.toggleConnect();
    this.driverMode = mode;
    const realBtn = document.getElementById('modeRealBtn');
    const simBtn = document.getElementById('modeSimBtn');
    if (mode === 'webusb') {
      realBtn.className = 'px-2.5 py-1 rounded transition font-medium flex items-center gap-1.5 bg-blue-600 text-white';
      simBtn.className = 'px-2.5 py-1 rounded transition font-medium flex items-center gap-1.5 text-slate-300 hover:text-white';
      this.log('已切换至【真实 WebUSB 硬件模式】(VID:0x1A86, PID:0x5507)');
    } else {
      simBtn.className = 'px-2.5 py-1 rounded transition font-medium flex items-center gap-1.5 bg-amber-600 text-white';
      realBtn.className = 'px-2.5 py-1 rounded transition font-medium flex items-center gap-1.5 text-slate-300 hover:text-white';
      this.log('已切换至【满速硬件仿真器模式】，精确模拟 660 KiB/s 读与 295~493 KiB/s 写吞吐。');
    }
  },

  async ensureConnected() {
    if (this.connected) return true;
    if (this.driverMode === 'mock') {
      await this.toggleConnect();
      return this.connected;
    }
    try {
      await this.toggleConnect();
      return this.connected;
    } catch (err) {
      this.log(`未检测到实体 WebUSB 设备 (${err.message})，已自动切换至【满速硬件仿真器】以便您测试！`);
      this.setDriverMode('mock');
      await this.toggleConnect();
      return this.connected;
    }
  },

  async toggleConnect() {
    if (this.connected) {
      await this.driver.disconnect();
      this.connected = false;
      this.updateConnectionUI();
      this.log('设备已断开。');
      return;
    }

    try {
      if (this.driverMode === 'webusb') {
        await this.driver.connectWebUSB();
      } else {
        await this.driver.connectMock();
      }
      this.connected = true;

      const protoVer = await this.driver.ping();
      const info = await this.driver.getInfo();
      const caps = await this.driver.getCaps();
      let ep0 = null;
      try { ep0 = await this.driver.queryEp0Status(); } catch (e) {}

      this.updateConnectionUI(info, caps, ep0);
      this.log(`连接成功 [${this.driver.isMock ? 'SIM' : 'WebUSB'}]: 协议=v${protoVer}, 固件=v${info.fwVersion}, UID=${ep0 ? ep0.uid : 'N/A'}, CAPS=0x${caps.caps.toString(16).padStart(4, '0')}`);
    } catch (err) {
      this.connected = false;
      this.updateConnectionUI();
      this.log(`连接错误: ${err.message}`);
      throw err;
    }
  },

  updateConnectionUI(info = null, caps = null, ep0 = null) {
    const dot = document.getElementById('connDot');
    const txt = document.getElementById('connText');
    const btn = document.getElementById('connectBtn');
    const lbl = document.getElementById('connectBtnLabel');
    const capsTxt = document.getElementById('capsSummaryText');

    if (this.connected && info) {
      dot.className = 'w-2 h-2 rounded-full bg-emerald-400 animate-pulse';
      txt.textContent = `${this.driver.isMock ? 'SIM' : 'USB'} FW:v${info.fwVersion} UID:${ep0 ? ep0.uid : '--'}`;
      btn.className = 'bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold px-3 py-1.5 rounded shadow flex items-center gap-1.5 transition';
      lbl.textContent = '断开连接';

      const c = caps ? caps.caps : 0;
      const capList = [];
      if (c & CH552_CONST.CAP_STREAM) capList.push('STREAM');
      if (c & CH552_CONST.CAP_DBL_BUF) capList.push('DBL_BUF(128B)');
      if (c & CH552_CONST.CAP_NOR_ACCEL) capList.push('NOR_ACCEL(0x23/24)');
      if (c & CH552_CONST.CAP_NAND_ACCEL) capList.push('NAND_ACCEL(0x25..27)');
      if (c & CH552_CONST.CAP_I2C) capList.push('I2C_24C(0x50..53)');
      capsTxt.textContent = `CAPS(0x${c.toString(16)}): ${capList.join(' | ')}`;
    } else {
      dot.className = 'w-2 h-2 rounded-full bg-rose-500';
      txt.textContent = '未连接设备';
      btn.className = 'bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold px-3 py-1.5 rounded shadow flex items-center gap-1.5 transition';
      lbl.textContent = '连接设备';
      capsTxt.textContent = 'CAPS: 未连接';
    }
  },

  async queryEp0Diag() {
    if (!(await this.ensureConnected())) return;
    try {
      const d = await this.driver.queryEp0Status();
      document.getElementById('diagSig').textContent = `${d.sig} (v${d.protoVer})`;
      document.getElementById('diagFw').textContent = `v${d.fwMajor}.${d.fwMinor}`;
      document.getElementById('diagUid').textContent = d.uid;
      const stageNames = { 0: '0 (空闲 Idle)', 1: '1 (执行命令中)', 2: '2 (命令返回后)' };
      document.getElementById('diagStage').textContent = `${stageNames[d.stage] || d.stage} / cmd=0x${d.lastCmd.toString(16).padStart(2,'0')}`;

      const hexDump = Array.from(d.raw).map((b, i) => {
        const h = b.toString(16).padStart(2, '0').toUpperCase();
        return (i % 16 === 0 ? `\n[0x${i.toString(16).padStart(2,'0')}] ` : '') + h;
      }).join(' ');

      document.getElementById('ep0RawDumpBox').innerHTML = `
        <div class="font-bold text-slate-700">EP0 (bRequest=0x42) 64字节寄存器实时快照:</div>
        <div class="grid grid-cols-3 gap-2 py-1 text-slate-600 border-b border-slate-100">
          <span>UEP2_3_MOD: 0x${d.uep23Mod.toString(16).padStart(2,'0')}</span>
          <span>UEP2_CTRL: 0x${d.uep2Ctrl.toString(16).padStart(2,'0')}</span>
          <span>UEP3_CTRL: 0x${d.uep3Ctrl.toString(16).padStart(2,'0')}</span>
          <span>Main Loop Tick: ${d.tick}</span>
          <span>USB ISR 计数: ${d.irqCount}</span>
          <span>EP3 OUT / EP2 IN: ${d.ep3Count} / ${d.ep2Count}</span>
        </div>
        <pre class="text-slate-700 bg-slate-100 p-2 rounded mt-1 overflow-x-auto">${hexDump.trim()}</pre>
      `;
      this.log(`EP0 诊断查询完成: FW=v${d.fwMajor}.${d.fwMinor}, Tick=${d.tick}, UID=${d.uid}`);
    } catch (err) {
      this.log(`EP0 状态查询失败: ${err.message}`);
    }
  }
});
