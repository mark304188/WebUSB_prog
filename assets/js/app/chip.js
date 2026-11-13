import { ProgrammerApp } from './core.js';
import { CHIP_DATABASE } from '../chips.js';

// Chip preset selection, protocol panels and buffer allocation.
Object.assign(ProgrammerApp.prototype, {
  selectChipType(type) {
    const first = CHIP_DATABASE.find(c => c.type === type);
    if (first) this.selectChipPreset(first);
  },

  selectChipPreset(chip, logChange = true) {
    this.currentChip = { ...chip };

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
    document.getElementById('lblVendor').textContent = chip.vendor;
    document.getElementById('inpChipSize').value = chip.size;
    document.getElementById('inpPageSize').value = chip.page;

    const rowErase = document.getElementById('rowEraseSize');
    const panelI2c = document.getElementById('panelI2cConfig');
    const panelSpi = document.getElementById('panelSpiConfig');
    const nandExtra = document.getElementById('nandExtraSettings');
    const norExtra = document.getElementById('norExtraSettings');

    if (chip.type === 'I2C') {
      rowErase.classList.add('hidden');
      panelI2c.classList.remove('hidden');
      panelSpi.classList.add('hidden');
      document.getElementById('i2cAddrBytes').value = String(chip.addrBytes || 1);
      document.getElementById('i2cBlkBits').value = String(chip.blkBits || 0);
      document.getElementById('svgChipLabel').textContent = '24Cxx';
    } else if (chip.type === 'SPI_NOR') {
      rowErase.classList.remove('hidden');
      document.getElementById('inpEraseSize').value = chip.erase || 4096;
      panelI2c.classList.add('hidden');
      panelSpi.classList.remove('hidden');
      nandExtra.classList.add('hidden');
      norExtra.classList.remove('hidden');
      document.getElementById('chkNor4ByteAddr').checked = !!chip.addr4B || chip.size > 16777216;
      document.getElementById('svgChipLabel').textContent = '25Qxx';
    } else if (chip.type === 'SPI_NAND') {
      rowErase.classList.remove('hidden');
      document.getElementById('inpEraseSize').value = chip.erase || 131072;
      document.getElementById('inpNandOob').value = chip.oob || 64;
      panelI2c.classList.add('hidden');
      panelSpi.classList.remove('hidden');
      nandExtra.classList.remove('hidden');
      norExtra.classList.add('hidden');
      document.getElementById('svgChipLabel').textContent = '35M/25N';
    }

    this.renderSocketPinout(chip.type);
    this.allocateBuffersForChip();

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

  onNandOobChange() {
    const oob = parseInt(document.getElementById('inpNandOob').value, 10) || 64;
    this.currentChip.oob = oob;
    document.getElementById('oobBadge').textContent = `${oob}B/页`;
    this.allocateBuffersForChip();
  },

  allocateBuffersForChip() {
    // Support up to 128 MB virtualized buffer
    const mainSize = Math.min(this.currentChip.size, 128 * 1024 * 1024);
    const newMain = new Uint8Array(mainSize);
    newMain.fill(0xFF);
    if (this.mainBuffer) {
      newMain.set(this.mainBuffer.subarray(0, Math.min(this.mainBuffer.length, mainSize)));
    }
    this.mainBuffer = newMain;
    document.getElementById('lblMainBufSize').textContent = this.formatByteSize(mainSize);

    // Allocate OOB buffer for NAND
    const oobPerPage = parseInt(document.getElementById('inpNandOob')?.value, 10) || 64;
    const pageCount = Math.min(65536, Math.ceil(mainSize / (this.currentChip.page || 2048)));
    this.oobBuffer = new Uint8Array(pageCount * oobPerPage);
    this.oobBuffer.fill(0xFF);

    this.modifiedSet.clear();
    this.mismatchSet.clear();
    this.selectedOffset = 0;
    this.setupHexVirtualScroll();
    this.updateCursorStats(true);
  },

  renderSocketPinout(type) {
    const grid = document.getElementById('pinoutGrid');
    if (type === 'I2C') {
      grid.innerHTML = `
        <div class="flex justify-between text-slate-700"><span>Pin 1: A0</span><span class="text-slate-400">P1.4</span></div>
        <div class="flex justify-between text-slate-700"><span>Pin 8: VCC</span><span class="text-rose-600 font-bold">3.3V</span></div>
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
        <div class="flex justify-between text-slate-700"><span>Pin 8: VCC</span><span class="text-rose-600 font-bold">3.3V</span></div>
        <div class="flex justify-between text-slate-700"><span>Pin 2: MISO</span><span class="text-emerald-600">P1.6</span></div>
        <div class="flex justify-between text-slate-700"><span>Pin 7: /HOLD</span><span class="text-slate-400">P3.4</span></div>
        <div class="flex justify-between text-slate-700"><span>Pin 3: /WP</span><span class="text-slate-400">P3.2</span></div>
        <div class="flex justify-between text-slate-700"><span>Pin 6: SCK</span><span class="text-blue-600">P1.7</span></div>
        <div class="flex justify-between text-slate-700"><span>Pin 4: GND</span><span class="text-slate-500">GND</span></div>
        <div class="flex justify-between text-slate-700"><span>Pin 5: MOSI</span><span class="text-emerald-600">P1.5</span></div>
      `;
    }
  },

  syncI2cAddrPins() {
    const val = parseInt(document.getElementById('i2cDevAddr').value, 16);
    document.getElementById('chkA0').checked = !!(val & 1);
    document.getElementById('chkA1').checked = !!(val & 2);
    document.getElementById('chkA2').checked = !!(val & 4);
  },

  updateI2cAddrFromPins() {
    const a0 = document.getElementById('chkA0').checked ? 1 : 0;
    const a1 = document.getElementById('chkA1').checked ? 2 : 0;
    const a2 = document.getElementById('chkA2').checked ? 4 : 0;
    document.getElementById('i2cDevAddr').value = '0x' + (0x50 | a2 | a1 | a0).toString(16);
  }
});
