import { CHIP_DATABASE } from '../chips.js?v=20261213l';
import { detectLanguage } from '../i18n.js?v=20261213l';
import { CH552HighSpeedDriver } from '../driver.js?v=20261213l';

// Web UI release version. Printed as the first console line so every copied
// log identifies the build that produced it.
export const APP_VERSION = '1.8';

// Main application controller. Behaviour is composed from the modules
// under ./ (connection, chip, hex-editor, files, operations, status, ui).
export class ProgrammerApp {
  constructor() {
    this.driverMode = 'ch552';
    this.connected = false;
    this.busy = false;
    this.abortRequested = false;

    // Prefer the imported 8 MB W25Q64 entry; fall back to any SPI NOR,
    // then to the built-in I2C presets if the database could not be loaded.
    const defaultChip =
      CHIP_DATABASE.find(c => c.type === 'SPI_NOR' && c.name === 'W25Q64') ||
      CHIP_DATABASE.find(c => c.type === 'SPI_NOR') ||
      CHIP_DATABASE[0];
    this.currentChip = { ...defaultChip };
    this.mainBuffer = new Uint8Array(this.currentChip.size);
    this.mainBuffer.fill(0xFF);
    this.oobBuffer = new Uint8Array(2048 * 64);
    this.oobBuffer.fill(0xFF);

    this.activeViewTab = 'hex'; // 'hex' | 'oob' | 'sniffer' | 'ep0'
    this.showUsbDebug = false;  // USB 抓包 / EP0 诊断默认隐藏
    this.oobMode = 'ondie';     // 'ondie' | 'separate' | 'physical'
    this.language = detectLanguage();
    this.modifiedSet = new Set();
    this.mismatchSet = new Set();
    this.oobMismatchSet = new Set();
    this._nandEccState = null;

    this.selectedOffset = 0;
    this.nibbleIndex = 0;
    this.rowHeight = 21;
    this.packetCount = 0;

    this.driver = new CH552HighSpeedDriver((dir, ep, bytes, note) => {
      this.appendSnifferPacket(dir, ep, bytes, note);
    });

    this.initEvents();
    this.selectChipPreset(this.currentChip, false);
    this.initWelcomeLogs();
    this.setLanguage(this.language, { persist: false, silent: true });
  }

  get activeBuffer() {
    return this.activeViewTab === 'oob' ? this.oobBuffer : this.mainBuffer;
  }

  initEvents() {
    // File Input
    document.getElementById('fileInput').addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) {
        this.loadFile(e.target.files[0]);
        e.target.value = '';
      }
    });

    // Drag & Drop firmware file anywhere on window
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      if (e.dataTransfer?.files?.length) {
        this.loadFile(e.dataTransfer.files[0]);
      }
    });

    // Direct Keyboard Hex Editing
    window.addEventListener('keydown', (e) => {
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
      if (this.activeViewTab !== 'hex' && this.activeViewTab !== 'oob') return;
      const buf = this.activeBuffer;
      if (!buf || buf.length === 0) return;

      const key = e.key.toUpperCase();
      if (/^[0-9A-F]$/.test(key)) {
        e.preventDefault();
        const val = parseInt(key, 16);
        let cur = buf[this.selectedOffset];
        if (this.nibbleIndex === 0) {
          cur = (val << 4) | (cur & 0x0F);
          buf[this.selectedOffset] = cur;
          this.modifiedSet.add(this.selectedOffset);
          this.nibbleIndex = 1;
        } else {
          cur = (cur & 0xF0) | val;
          buf[this.selectedOffset] = cur;
          this.modifiedSet.add(this.selectedOffset);
          this.nibbleIndex = 0;
          if (this.selectedOffset < buf.length - 1) this.selectedOffset++;
        }
        this.renderVisibleHexRows();
        this.updateCursorStats(false);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (this.selectedOffset < buf.length - 1) this.selectedOffset++;
        this.nibbleIndex = 0;
        this.renderVisibleHexRows();
        this.updateCursorStats(false);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (this.selectedOffset > 0) this.selectedOffset--;
        this.nibbleIndex = 0;
        this.renderVisibleHexRows();
        this.updateCursorStats(false);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (this.selectedOffset + 16 < buf.length) this.selectedOffset += 16;
        this.nibbleIndex = 0;
        this.renderVisibleHexRows();
        this.updateCursorStats(false);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (this.selectedOffset - 16 >= 0) this.selectedOffset -= 16;
        this.nibbleIndex = 0;
        this.renderVisibleHexRows();
        this.updateCursorStats(false);
      }
    });

    window.addEventListener('click', (e) => {
      if (!e.target.closest('.relative')) this.closeDropdowns();
    });
    window.addEventListener('resize', () => this.renderVisibleHexRows());
    this.setupMobileLayout();
  }

  initWelcomeLogs() {
    this.log(`网页烧录器 v${APP_VERSION} (SPI NOR / SPI NAND / I2C 24Cxx) - CH552 WebUSB, 协议 v1.0`);
    this.log('已启用优化: [1] 取消64B JS切片 [2] 64KB~256KB OS级大块突发 [3] Promise.all 多URB预挂起流水线 [4] 零GC命令头抓包');
    this.log('--------------------------------------------------------------------------------');
    this.log(`当前选择:  ${this.currentChip.name} (${this.formatBits(this.currentChip.size)}, ${this.currentChip.size.toLocaleString()} bytes)`);
    this.log('USB 调试选项默认隐藏，可在左侧「设备连接」面板中开启。');
    this.log('--------------------------------------------------------------------------------');
  }

  log(msg) {
    const el = document.getElementById('logConsole');
    const ts = new Date().toTimeString().split(' ')[0];
    el.textContent += `[${ts}] ${msg}\n`;
    el.scrollTop = el.scrollHeight;
  }

  clearLogs() {
    document.getElementById('logConsole').textContent = '';
  }

  copyLogs() {
    const text = document.getElementById('logConsole').textContent;
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    this.log('已复制全部日志到剪贴板。');
  }

  appendSnifferPacket(dir, ep, bytes, note) {
    if (!this.showUsbDebug) return;
    this.packetCount++;
    document.getElementById('packetCountBadge').textContent = this.packetCount;
    const list = document.getElementById('snifferList');
    const hexStr = Array.from(bytes.subarray(0, 24)).map(b => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');
    const row = document.createElement('div');
    row.className = 'flex items-center gap-2 py-0.5 border-b border-slate-900 font-mono text-[11px]';
    const badgeColor = dir === 'OUT' ? 'bg-blue-900/70 text-blue-300' : 'bg-emerald-900/70 text-emerald-300';
    row.innerHTML = `
      <span class="text-slate-500 w-12 shrink-0">#${this.packetCount}</span>
      <span class="px-1.5 rounded ${badgeColor} shrink-0">${dir} ${ep}</span>
      <span class="text-amber-300 shrink-0">${note}</span>
      <span class="text-slate-400 truncate">${hexStr}${bytes.length > 24 ? ' ...' : ''}</span>
    `;
    list.appendChild(row);
    if (list.children.length > 150) list.removeChild(list.firstChild);
    if (this.activeViewTab === 'sniffer') list.scrollTop = list.scrollHeight;
  }

  clearSniffer() {
    this.packetCount = 0;
    document.getElementById('packetCountBadge').textContent = '0';
    document.getElementById('snifferList').innerHTML = '';
  }

  formatBits(bytes) {
    const bits = bytes * 8;
    if (bits >= 1024 * 1024 * 1024) return `${(bits / (1024 * 1024 * 1024)).toFixed(0)} Gbits`;
    if (bits >= 1024 * 1024) return `${(bits / (1024 * 1024)).toFixed(0)} Mbits`;
    return `${(bits / 1024).toFixed(0)} Kbits`;
  }

  formatByteSize(bytes) {
    if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(bytes % 1073741824 === 0 ? 0 : 2)} GB`;
    if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(bytes % 1048576 === 0 ? 0 : 1)} MB`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${bytes} B`;
  }

  /** Verbose accelerator trace; off unless the USB debug panel enables it. */
  debugEnabled() {
    return document.getElementById('chkDebugTrace')?.checked === true;
  }

  getPipelineConfig() {
    const chunkBytes = parseInt(document.getElementById('selChunkSize').value, 10) || 262144;
    const urbDepth = parseInt(document.getElementById('selUrbDepth').value, 10) || 8;
    return { chunkBytes, urbDepth };
  }

  setBusy(isBusy, label = '就绪 (Idle)') {
    this.busy = isBusy;
    if (!isBusy) this.abortRequested = false;
    ['btnRead', 'btnWrite', 'btnErase', 'btnBlank', 'btnVerify', 'btnDetect'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.disabled = isBusy;
    });
    document.getElementById('btnStop').disabled = !isBusy;
    document.getElementById('progressText').textContent = label;
  }

  updateProgressTelemetry(doneBytes, totalBytes, startTime, lastChunkBytes, lastChunkTimeMs, actionTitle) {
    const pct = Math.min(100, Math.round((doneBytes / Math.max(1, totalBytes)) * 100));
    const totalElapsedSec = Math.max(0.001, (performance.now() - startTime) / 1000);
    const avgKib = (doneBytes / 1024) / totalElapsedSec;
    const instKib = lastChunkTimeMs > 0 ? ((lastChunkBytes / 1024) / (lastChunkTimeMs / 1000)) : avgKib;
    const actionEn = {
      '读取 I2C': 'Read I2C',
      '满速读 NOR': 'Read NOR',
      '满速读 NAND': 'Read NAND',
      '擦除 I2C': 'Erase I2C',
      '加速擦除 NOR': 'Erase NOR',
      '擦除 NOR': 'Erase NOR',
      '块擦除 NAND': 'Erase NAND',
      '烧录 I2C': 'Program I2C',
      '满速写 NOR': 'Program NOR',
      '满速写 NAND': 'Program NAND',
      '校验 I2C': 'Verify I2C',
      '满速校验 NOR': 'Verify NOR',
      '满速校验 NAND': 'Verify NAND',
      '基准测试 读': 'Benchmark read',
      '基准测试 写': 'Benchmark write'
    };
    const action = this.language === 'en' ? (actionEn[actionTitle] || actionTitle) : actionTitle;

    document.getElementById('progressBar').style.width = `${pct}%`;
    document.getElementById('progressText').textContent =
      `${action}: ${pct}% (${this.formatByteSize(doneBytes)} / ${this.formatByteSize(totalBytes)})`;
    document.getElementById('speedInstantLabel').textContent =
      this.language === 'en' ? `Now: ${instKib.toFixed(1)} KiB/s` : `瞬时: ${instKib.toFixed(1)} KiB/s`;
    document.getElementById('speedAvgLabel').textContent =
      this.language === 'en' ? `Avg: ${avgKib.toFixed(1)}` : `均值: ${avgKib.toFixed(1)}`;
  }

  abortOperation() {
    if (this.busy) {
      this.abortRequested = true;
      this.log('已发出中止信号，将在当前 URB 块完成时立即停止...');
    }
  }
}
