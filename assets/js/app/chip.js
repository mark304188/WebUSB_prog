import { ProgrammerApp } from './core.js?v=20261213l';
import { CHIP_DATABASE } from '../chips.js?v=20261213l';

// Largest buffer we are willing to allocate. 1 GiB covers 8 Gbit parts and is
// still comfortable for a desktop browser (Chrome's typed-array limit is 4 GiB).
const MAX_BUFFER_BYTES = 1024 * 1024 * 1024;

// Chip preset selection, protocol panels and buffer allocation.
Object.assign(ProgrammerApp.prototype, {
  selectChipType(type) {
    const first = CHIP_DATABASE.find(c => c.type === type);
    if (first) this.selectChipPreset(first);
  },

  getStorageOptions() {
    // 存储器参数全部由当前芯片预设自动推导，避免手动配置。
    return {
      use4ByteAddress: !!this.currentChip.addr4B || this.currentChip.size > 16 * 1024 * 1024,
      oobSize: this.currentChip.oob || 64,
      fastCache: 1
    };
  },

  getNandGeometry() {
    const page = this.currentChip.page || 2048;
    const oob = this.currentChip.oob || 64;
    const capacity = Math.min(this.currentChip.size, MAX_BUFFER_BYTES);
    const pages = Math.ceil(capacity / page);
    return { page, oob, stride: page + oob, pages, capacity, physicalSize: pages * (page + oob) };
  },

  parsePhysicalNand(buffer, geom = this.getNandGeometry()) {
    const main = new Uint8Array(geom.pages * geom.page);
    main.fill(0xFF);
    const oob = new Uint8Array(geom.pages * geom.oob);
    oob.fill(0xFF);
    for (let p = 0; p < geom.pages; p++) {
      const src = p * geom.stride;
      if (src >= buffer.length) break;
      main.set(buffer.subarray(src, Math.min(src + geom.page, buffer.length)), p * geom.page);
      const oobSrc = src + geom.page;
      if (oobSrc < buffer.length) {
        oob.set(buffer.subarray(oobSrc, Math.min(oobSrc + geom.oob, buffer.length)), p * geom.oob);
      }
    }
    return { main, oob };
  },

  buildPhysicalNand(main, oob, geom = this.getNandGeometry()) {
    const out = new Uint8Array(geom.physicalSize);
    out.fill(0xFF);
    for (let p = 0; p < geom.pages; p++) {
      const dst = p * geom.stride;
      if (main && p * geom.page < main.length) {
        out.set(main.subarray(p * geom.page, Math.min((p + 1) * geom.page, main.length)), dst);
      }
      if (oob && p * geom.oob < oob.length) {
        out.set(oob.subarray(p * geom.oob, Math.min((p + 1) * geom.oob, oob.length)), dst + geom.page);
      }
    }
    return out;
  },

  onNandOobModeChange() {
    if (this.currentChip.type !== 'SPI_NAND') return;
    const select = document.getElementById('nandOobMode');
    const mode = select.value;
    if (!['ondie', 'separate', 'physical'].includes(mode) || mode === this.oobMode) return;

    const geom = this.getNandGeometry();
    let mainData;
    let oobData;
    if (this.oobMode === 'physical') {
      const parsed = this.parsePhysicalNand(this.mainBuffer, geom);
      mainData = parsed.main;
      oobData = parsed.oob;
    } else {
      mainData = this.mainBuffer;
      oobData = this.oobBuffer;
    }

    this.oobMode = mode;
    if (mode === 'physical') {
      this.allocateBuffersForChip(this.buildPhysicalNand(mainData, oobData, geom), null);
    } else {
      this.allocateBuffersForChip(mainData, oobData);
    }
    this.oobMismatchSet.clear();
    this.refreshConditionalTabs();
    this.updateNandOobHint();
    this.log(`NAND OOB 处理方式已切换为: ${select.options[select.selectedIndex].text}`);
  },

  updateNandOobHint() {
    const hint = document.getElementById('nandOobHint');
    if (!hint) return;
    const text = {
      ondie: '只编辑主数据；OOB/ECC 由芯片片上 ECC 自动生成，OOB 标签隐藏。',
      separate: '主数据与 OOB 分开编辑；写入时按页拼接，OOB 标签可编辑。',
      physical: '主存储器按“主区 + OOB”的物理页排列显示，OOB 直接在主区中编辑。'
    }[this.oobMode] || '';
    hint.textContent = text;
  },

  selectChipPreset(chip, logChange = true) {
    this.currentChip = { ...chip };
    this._nandEccState = null;

    const tabs = { I2C: 'tabTypeI2C', SPI_NOR: 'tabTypeNOR', SPI_NAND: 'tabTypeNAND' };
    Object.entries(tabs).forEach(([k, id]) => {
      const el = document.getElementById(id);
      el.className = k === chip.type
        ? 'py-1 rounded transition bg-white text-blue-700 shadow-2xs font-bold'
        : 'py-1 rounded transition text-slate-600 hover:text-slate-900';
    });

    document.getElementById('chipNameInput').value = chip.name;
    document.getElementById('lblChipProtocol').textContent =
      chip.type === 'I2C' ? 'I2C (24Cxx EEPROM)' : (chip.type === 'SPI_NOR' ? 'SPI NOR Flash' : 'SPI NAND Flash');
    document.getElementById('lblBitCapacity').textContent = this.formatBits(chip.size);
    const mobileSummary = document.getElementById('chipInfoMobileSummary');
    if (mobileSummary) mobileSummary.textContent = ` · ${chip.name} ${this.formatBits(chip.size)}`;
    document.getElementById('lblVendor').textContent = chip.vendor;
    document.getElementById('inpChipSize').value = chip.size;
    document.getElementById('inpPageSize').value = chip.page;

    const rowErase = document.getElementById('rowEraseSize');
    const panelI2c = document.getElementById('panelI2cConfig');
    const panelNandOob = document.getElementById('panelNandOob');

    if (chip.type === 'I2C') {
      rowErase.classList.add('hidden');
      panelNandOob.classList.add('hidden');
      panelI2c.classList.remove('hidden');
      document.getElementById('i2cAddrBytes').value = String(chip.addrBytes || 1);
      document.getElementById('i2cBlkBits').value = String(chip.blkBits || 0);
      document.getElementById('svgChipLabel').textContent = '24Cxx';
    } else if (chip.type === 'SPI_NOR') {
      rowErase.classList.remove('hidden');
      document.getElementById('inpEraseSize').value = chip.erase || 4096;
      panelNandOob.classList.add('hidden');
      panelI2c.classList.add('hidden');
      document.getElementById('svgChipLabel').textContent = '25Qxx';
    } else if (chip.type === 'SPI_NAND') {
      rowErase.classList.remove('hidden');
      document.getElementById('inpEraseSize').value = chip.erase || 131072;
      panelNandOob.classList.remove('hidden');
      panelI2c.classList.add('hidden');
      document.getElementById('nandOobMode').value = this.oobMode;
      this.updateNandOobHint();
      document.getElementById('oobBadge').textContent = `${chip.oob || 64}B/页`;
      document.getElementById('svgChipLabel').textContent = '35M/25N';
    }

    this.renderSocketPinout(chip.type);
    const zifChip = document.getElementById('zifChipGroup');
    if (zifChip) {
      // 24Cxx 保持在右侧 8 脚位；25 系列（NOR/NAND）放到最左侧 8 脚位。
      zifChip.setAttribute('transform', chip.type === 'I2C' ? 'translate(0 0)' : 'translate(-68 0)');
    }
    this.allocateBuffersForChip();
    this.refreshConditionalTabs();

    if (logChange) {
      this.log('--------------------------------------------------------------------------------');
      this.log(`当前选择:  ${chip.name} ${this.formatBits(chip.size)}, ${chip.size.toLocaleString()} bytes (Page=${chip.page}B)`);
      this.log('--------------------------------------------------------------------------------');
    }
  },

  onChipParamEdit() {
    this.currentChip.size = Math.max(16, parseInt(document.getElementById('inpChipSize').value, 10) || 512);
    this.currentChip.page = Math.max(8, parseInt(document.getElementById('inpPageSize').value, 10) || 16);
    this.currentChip.erase = Math.max(256, parseInt(document.getElementById('inpEraseSize').value, 10) || 4096);
    document.getElementById('lblBitCapacity').textContent = this.formatBits(this.currentChip.size);
    this.allocateBuffersForChip();
  },

  allocateBuffersForChip(mainData = null, oobData = null) {
    const isNand = this.currentChip.type === 'SPI_NAND';
    const geom = this.getNandGeometry();
    let mainSize = Math.min(this.currentChip.size, MAX_BUFFER_BYTES);
    if (this.currentChip.size > MAX_BUFFER_BYTES) {
      this.log(`芯片容量 ${this.formatByteSize(this.currentChip.size)} 超过缓冲区上限，已限制为 ${this.formatByteSize(MAX_BUFFER_BYTES)}`);
    }
    if (isNand && this.oobMode === 'physical') {
      mainSize = Math.min(geom.physicalSize, MAX_BUFFER_BYTES);
      if (geom.physicalSize > MAX_BUFFER_BYTES) {
        this.log(`物理排列缓冲区需要 ${this.formatByteSize(geom.physicalSize)}，已截断到 ${this.formatByteSize(MAX_BUFFER_BYTES)}`);
      }
    }

    let newMain;
    try {
      newMain = new Uint8Array(mainSize);
      newMain.fill(0xFF);
    } catch (e) {
      this.log(`缓冲区分配失败 (${this.formatByteSize(mainSize)}): ${e.message}。请改用更小的芯片容量或关闭其他标签页。`);
      return;
    }
    if (mainData) {
      newMain.set(mainData.subarray(0, Math.min(mainData.length, mainSize)));
    } else if (this.mainBuffer && !(isNand && this.oobMode === 'physical')) {
      newMain.set(this.mainBuffer.subarray(0, Math.min(this.mainBuffer.length, mainSize)));
    }
    this.mainBuffer = newMain;
    const suffix = isNand && this.oobMode === 'physical' ? ' 物理' : '';
    document.getElementById('lblMainBufSize').textContent = this.formatByteSize(mainSize) + suffix;

    // Always keep an OOB buffer for NAND reads/conversion. It is only exposed
    // as a separate editor tab in "separate" mode.
    const oobPerPage = isNand ? geom.oob : 64;
    const pageCount = isNand ? geom.pages : Math.min(65536, Math.ceil(mainSize / (this.currentChip.page || 2048)));
    this.oobBuffer = new Uint8Array(pageCount * oobPerPage);
    this.oobBuffer.fill(0xFF);
    if (oobData) {
      this.oobBuffer.set(oobData.subarray(0, Math.min(oobData.length, this.oobBuffer.length)));
    }

    this.modifiedSet.clear();
    this.mismatchSet.clear();
    this.oobMismatchSet.clear();
    this.selectedOffset = 0;
    this.setupHexVirtualScroll();
    this.updateCursorStats(true);
  },

  renderSocketPinout(type) {
    const grid = document.getElementById('pinoutGrid');
    if (type === 'I2C') {
      grid.innerHTML = `
        <div class="flex justify-between text-slate-700"><span>Pin 1: A0</span><span class="text-slate-400">P1.4</span></div>
        <div class="flex justify-between text-slate-700"><span>Pin 8: VCC</span><span class="text-slate-500">VCC</span></div>
        <div class="flex justify-between text-slate-700"><span>Pin 2: A1</span><span class="text-slate-400">P1.6</span></div>
        <div class="flex justify-between text-slate-700"><span>Pin 7: WP</span><span class="text-slate-400">P3.4</span></div>
        <div class="flex justify-between text-slate-700"><span>Pin 3: A2</span><span class="text-slate-400">P3.2</span></div>
        <div class="flex justify-between text-slate-700"><span>Pin 6: SCL</span><span class="text-blue-600">P1.7</span></div>
        <div class="flex justify-between text-slate-700"><span>Pin 4: GND</span><span class="text-slate-500">GND</span></div>
        <div class="flex justify-between text-slate-700"><span>Pin 5: SDA</span><span class="text-emerald-600">P1.5</span></div>
      `;
    } else {
      grid.innerHTML = `
        <div class="flex justify-between text-slate-700"><span>Pin 1: /CS</span><span class="text-blue-600">P1.4</span></div>
        <div class="flex justify-between text-slate-700"><span>Pin 8: VCC</span><span class="text-slate-500">VCC</span></div>
        <div class="flex justify-between text-slate-700"><span>Pin 2: MISO</span><span class="text-emerald-600">P1.6</span></div>
        <div class="flex justify-between text-slate-700"><span>Pin 7: /HOLD</span><span class="text-slate-400">P3.4</span></div>
        <div class="flex justify-between text-slate-700"><span>Pin 3: /WP</span><span class="text-slate-400">P3.2</span></div>
        <div class="flex justify-between text-slate-700"><span>Pin 6: SCK</span><span class="text-blue-600">P1.7</span></div>
        <div class="flex justify-between text-slate-700"><span>Pin 4: GND</span><span class="text-slate-500">GND</span></div>
        <div class="flex justify-between text-slate-700"><span>Pin 5: MOSI</span><span class="text-emerald-600">P1.5</span></div>
      `;
    }
  },

  // 24Cxx 的 A2/A1/A0 地址脚固定接地，器件地址恒为 0x50。
});
