import { ProgrammerApp } from './core.js';
import { CH552_CONST } from '../constants.js';
import { CH552HighSpeedDriver } from '../driver.js';
import { CH341Driver } from '../ch341-driver.js';
// CH341A support is temporarily disabled. Uncomment this import together with
// the blocks marked "CH341A / serprog (disabled)" to turn it back on.
// import { CH341Driver } from '../ch341-driver.js?v=20261115p';

// Device mode selection, WebUSB connect/disconnect and EP0 diagnostics.
const MODE_META = {
  ch552: { label: 'CH552', dot: 'bg-blue-500', option: 'modeOptionCh552' },
  // CH341A / serprog (disabled)
  // ch341: { label: 'CH341A', dot: 'bg-cyan-500', option: 'modeOptionCh341' },
  // serprog: { label: 'serprog (预留)', dot: 'bg-violet-500', option: 'modeOptionSerprog' },
  mock: { label: '硬件仿真器', dot: 'bg-amber-500', option: 'modeOptionMock' }
};

const MODE_OPTION_ACTIVE = 'w-full text-left px-2.5 py-1.5 flex items-center justify-between bg-blue-50 text-blue-700 font-semibold';
const MODE_OPTION_INACTIVE = 'w-full text-left px-2.5 py-1.5 flex items-center justify-between text-slate-700 hover:bg-slate-50';
// CH341A / serprog (disabled): modes that exist in the code but are not
// selectable from the UI right now.
const DISABLED_MODES = new Set(['ch341', 'serprog']);

Object.assign(ProgrammerApp.prototype, {
  setDriverMode(mode) {
    const meta = MODE_META[mode];
    if (!meta) {
      if (DISABLED_MODES.has(mode)) this.log(`【${mode}】模式支持已暂时关闭。`);
      return;
    }
    if (this.connected) this.toggleConnect();
    this.driverMode = mode;

    const label = document.getElementById('modeLabel');
    const dot = document.getElementById('modeDot');
    if (label) label.textContent = meta.label;
    if (dot) dot.className = `w-2 h-2 rounded-full ${meta.dot}`;

    Object.entries(MODE_META).forEach(([key, info]) => {
      const el = document.getElementById(info.option);
      if (el) el.className = key === mode ? MODE_OPTION_ACTIVE : MODE_OPTION_INACTIVE;
    });
    document.getElementById('modeMenu')?.classList.add('hidden');

    if (mode === 'ch552') {
      this.log('已切换至【CH552 WebUSB 硬件模式】(VID:0x1A86, PID:0x5507)');
    // CH341A / serprog (disabled)
    // } else if (mode === 'ch341') {
    //   this.log('已切换至【CH341A SPI 硬件模式】(VID:0x1A86, PID:0x5512)');
    } else if (mode === 'mock') {
      this.log('已切换至【满速硬件仿真器模式】，精确模拟 660 KiB/s 读与 295~493 KiB/s 写吞吐。');
    } else {
      this.log(`已切换至【${mode} 模式】(预留接口，驱动尚未接入)。`);
    }
    this.updateModeSpecificUI();
  },

  supportsUsbDebug() {
    return this.driverMode === 'ch552' || this.driverMode === 'mock';
  },

  supportsAcceleration() {
    return this.supportsUsbDebug();
  },

  updateModeSpecificUI() {
    const debugSupported = this.supportsUsbDebug();
    document.getElementById('usbDebugToggleRow')?.classList.toggle('hidden', !debugSupported);
    document.getElementById('hwAccelRow')?.classList.toggle('hidden', !this.supportsAcceleration());
    if (!debugSupported) {
      this.showUsbDebug = false;
      const checkbox = document.getElementById('chkShowUsbDebug');
      if (checkbox) checkbox.checked = false;
    }
    this.refreshConditionalTabs();
  },

  createDriver() {
    const sniffer = (dir, ep, bytes, note) => this.appendSnifferPacket(dir, ep, bytes, note);
    // CH341A / serprog (disabled)
    // if (this.driverMode === 'ch341') {
    //   const driver = new CH341Driver(sniffer);
    //   driver.onRetry = ({ label, attempt, retries, error }) => { ... };
    //   driver.onChunkChange = (bytes, error) => { ... };
    //   driver.onSpeedChange = () => { ... };
    //   driver.onReset = ({ ok, degraded, method, ms, drained, error }) => { ... };
    //   return driver;
    // }
    return new CH552HighSpeedDriver(sniffer);
  },

  async ensureConnected() {
    if (this.connected) return true;
    // CH341A / serprog (disabled)
    // if (DISABLED_MODES.has(this.driverMode)) { ... }
    if (this.driverMode === 'mock') {
      await this.toggleConnect();
      return this.connected;
    }

    await this.toggleConnect();
    if (this.connected) return true;

    this.log('未检测到 CH552 WebUSB 设备，已自动切换至【满速硬件仿真器】以便您测试！');
    this.setDriverMode('mock');
    await this.toggleConnect();
    return this.connected;
  },

  // CH341A / serprog (disabled)
  // getCh341ConnectionHint() {
  //   const ua = navigator.userAgent || '';
  //   if (/Windows/i.test(ua)) {
  //     return [
  //       'Windows 提示：CH341A 需要可被浏览器访问的 WinUSB/libusb 驱动。',
  //       '可用 Zadig 将 1A86:5512 的接口绑定到 WinUSB，并关闭其他占用该设备的程序。'
  //     ];
  //   }
  //   if (/Linux/i.test(ua)) {
  //     return [
  //       'Linux 提示：系统 spi-ch341 内核驱动会占用 CH341A 接口，WebUSB 无法直接接管。',
  //       '先查找设备：lsusb -d 1a86:5512',
  //       '解除内核驱动：sudo modprobe -r spi-ch341',
  //       '或按接口名解绑：',
  //       '  IFACE=$(ls /sys/bus/usb/drivers/spi-ch341/ | grep ":")',
  //       '  echo -n "$IFACE" | sudo tee /sys/bus/usb/drivers/spi-ch341/unbind',
  //       '并授予当前用户 USB 读写权限（udev 规则 MODE="0666"，或临时 sudo chmod 666 /dev/bus/usb/BBB/DDD）。',
  //       'udev 规则示例：SUBSYSTEM=="usb", ATTR{idVendor}=="1a86", ATTR{idProduct}=="5512", MODE="0666"',
  //       '解除后建议重新插拔 CH341A；若驱动自动重新绑定，可临时屏蔽：',
  //       '  echo "blacklist spi-ch341" | sudo tee /etc/modprobe.d/blacklist-spi-ch341.conf',
  //       '测试完成后可重新加载驱动：sudo modprobe spi-ch341'
  //     ];
  //   }
  //   return [
  //     'CH341A 提示：请确认系统驱动未占用该 USB 接口，并允许浏览器访问 1A86:5512。'
  //   ];
  // },

  async toggleConnect() {
    if (this.connected) {
      await this.driver.disconnect();
      this.connected = false;
      this._nandEccState = null;
      this.updateConnectionUI();
      this.log('设备已断开。');
      return;
    }

    // CH341A / serprog (disabled)
    if (DISABLED_MODES.has(this.driverMode)) {
      this.log(`【${this.driverMode}】模式支持已暂时关闭，无法连接。请选择 CH552 或硬件仿真器。`);
      return;
    }

    this.driver = this.createDriver();

    try {
      if (this.driverMode === 'ch552') {
        await this.driver.connectWebUSB();
      } else if (this.driverMode === 'mock') {
        await this.driver.connectMock();
      } else {
        return;
      }
      this.connected = true;

      const protoVer = await this.driver.ping();
      const info = await this.driver.getInfo();
      const caps = await this.driver.getCaps();
      let ep0 = null;
      try { ep0 = await this.driver.queryEp0Status(); } catch (e) {}

      this.updateConnectionUI(info, caps, ep0);
      const linkName = this.driver.isMock ? 'SIM' : 'WebUSB';
      this.log(`连接成功 [${linkName}]: 协议=v${protoVer}, 固件=v${info.fwVersion}, UID=${ep0 ? ep0.uid : 'N/A'}, CAPS=0x${caps.caps.toString(16).padStart(4, '0')}`);
    } catch (err) {
      this.connected = false;
      this.updateConnectionUI();
      this.log(`连接错误: ${err.message}`);
      // CH341A / serprog (disabled): connection hints for 1A86:5512
    }
  },

  updateConnectionUI(info = null, caps = null, ep0 = null) {
    const dot = document.getElementById('connDot');
    const txt = document.getElementById('connText');
    const btn = document.getElementById('connectBtn');
    const lbl = document.getElementById('connectBtnLabel');
    const capsTxt = document.getElementById('capsSummaryText');

    if (this.connected && info) {
      dot.className = 'w-2 h-2 shrink-0 rounded-full bg-emerald-400 animate-pulse';
      const linkName = this.driver.isMock ? 'SIM' : 'USB';
      txt.textContent = `${linkName} FW:v${info.fwVersion} UID:${ep0 ? ep0.uid : '--'}`;
      btn.className = 'w-full bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold px-3 py-1.5 rounded shadow flex items-center justify-center gap-1.5 transition';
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
      dot.className = 'w-2 h-2 shrink-0 rounded-full bg-rose-500';
      txt.textContent = '未连接设备';
      btn.className = 'w-full bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold px-3 py-1.5 rounded shadow flex items-center justify-center gap-1.5 transition';
      lbl.textContent = '连接设备';
      capsTxt.textContent = 'CAPS: 未连接';
    }
  },

  async queryEp0Diag() {
    // CH341A / serprog (disabled)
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
