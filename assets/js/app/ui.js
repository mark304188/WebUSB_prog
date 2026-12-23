import { ProgrammerApp } from './core.js?v=20261213l';
import { CHIP_DATABASE } from '../chips.js?v=20261213l';
import { applyLanguage } from '../i18n.js?v=20261213l';

// Workspace tabs, dropdowns and chip selection modal.
Object.assign(ProgrammerApp.prototype, {
  /**
   * Mobile (<= 767px): sidebar info cards fold into accordion rows so the hex
   * editor is reachable without scrolling past ~700px of panels.  The
   * 设备连接 card stays open; 芯片信息 and the ZIF socket start collapsed and
   * remember what the user opened.  Desktop ignores all of it.
   */
  setupMobileLayout() {
    const mq = window.matchMedia('(max-width: 767px)');
    const boxes = () => document.querySelectorAll('#sidebar .group-box.m-collapse');

    const apply = () => {
      boxes().forEach(box => {
        if (mq.matches) {
          if (!box.dataset.userToggled) box.classList.add('m-collapsed');
        } else {
          box.classList.remove('m-collapsed');
        }
      });
    };

    document.querySelectorAll('#sidebar .group-box.m-collapse').forEach(box => {
      if (box.dataset.mobileBound) return;
      box.dataset.mobileBound = '1';
      box.addEventListener('click', (e) => {
        if (!mq.matches) return;
        const collapsed = box.classList.contains('m-collapsed');
        if (!collapsed && !e.target.closest('.group-box-title')) return;
        box.dataset.userToggled = '1';
        box.classList.toggle('m-collapsed');
      });
    });

    apply();
    if (!this._mobileMqBound) {
      this._mobileMqBound = true;
      const onChange = () => { boxes().forEach(b => delete b.dataset.userToggled); apply(); };
      if (mq.addEventListener) mq.addEventListener('change', onChange);
      else if (mq.addListener) mq.addListener(onChange);
    }
  },

  switchWorkspaceTab(tab) {
    if (tab === 'oob' && (this.currentChip.type !== 'SPI_NAND' || this.oobMode !== 'separate')) tab = 'hex';
    if ((tab === 'sniffer' || tab === 'ep0') && !this.showUsbDebug) tab = 'hex';
    this.activeViewTab = tab;
    const hexView = document.getElementById('viewHexEditor');
    const snifferView = document.getElementById('viewPacketSniffer');
    const ep0View = document.getElementById('viewEp0Diag');

    const tabButtons = {
      hex: document.getElementById('tabMainMem'),
      oob: document.getElementById('tabOobMem'),
      sniffer: document.getElementById('tabSniffer'),
      ep0: document.getElementById('tabEp0')
    };

    Object.entries(tabButtons).forEach(([k, btn]) => {
      if (k === tab) {
        btn.className = k === 'sniffer'
          ? 'px-3 py-1.5 rounded-t border border-b-0 border-slate-300 bg-slate-950 text-emerald-400 font-semibold -mb-px flex items-center gap-1.5'
          : 'px-3 py-1.5 rounded-t border border-b-0 border-slate-300 bg-white text-blue-700 font-semibold -mb-px flex items-center gap-1';
      } else {
        btn.className = 'px-3 py-1.5 rounded-t border border-transparent text-slate-600 hover:text-slate-900 flex items-center gap-1';
      }
    });

    hexView.classList.add('hidden');
    snifferView.classList.add('hidden');
    ep0View.classList.add('hidden');

    if (tab === 'hex' || tab === 'oob') {
      hexView.classList.remove('hidden');
      document.getElementById('hexHeaderAddrLabel').textContent = tab === 'oob' ? 'OOB Offset' : 'Address';
      this.selectedOffset = 0;
      this.setupHexVirtualScroll();
      this.updateCursorStats(false);
    } else if (tab === 'sniffer') {
      snifferView.classList.remove('hidden');
    } else if (tab === 'ep0') {
      ep0View.classList.remove('hidden');
    }

    this.refreshConditionalTabs();
  },

  refreshConditionalTabs() {
    const isNand = this.currentChip?.type === 'SPI_NAND';
    const showDebug = !!this.showUsbDebug;

    // NAND OOB 只在 NAND 芯片且采用独立 OOB 处理时显示
    const showOob = isNand && this.oobMode === 'separate';
    document.getElementById('tabOobMem')?.classList.toggle('hidden', !showOob);

    // 24Cxx 没有自动检测型号功能，直接隐藏两处「检测」按钮
    // （工具栏的「读ID/检测」和芯片信息区的「检测芯片」）。
    // 用行内 display 覆盖 .tb-btn 的 display:flex（.hidden 与它同权重，会被后者覆盖）。
    const isI2c = this.currentChip?.type === 'I2C';
    const detectBtn = document.getElementById('btnDetect');
    if (detectBtn) detectBtn.style.display = isI2c ? 'none' : '';
    const panelDetectBtn = document.getElementById('btnDetectChipPanel');
    if (panelDetectBtn) panelDetectBtn.style.display = isI2c ? 'none' : '';
    // 只剩「查找型号...」时让它占满整行
    const chipSearchBtn = document.getElementById('btnChipSearch');
    if (chipSearchBtn) chipSearchBtn.style.gridColumn = isI2c ? '1 / -1' : '';

    // USB 调试：调试面板、抓包标签和 EP0 标签一起显示/隐藏
    document.getElementById('usbDebugPanel')?.classList.toggle('hidden', !showDebug);
    document.getElementById('tabSniffer')?.classList.toggle('hidden', !showDebug);
    document.getElementById('tabEp0')?.classList.toggle('hidden', !showDebug);

    const activeIsHidden =
      (!showOob && this.activeViewTab === 'oob') ||
      (!showDebug && (this.activeViewTab === 'sniffer' || this.activeViewTab === 'ep0'));

    if (activeIsHidden) this.switchWorkspaceTab('hex');
  },

  toggleUsbDebug() {
    this.showUsbDebug = !!document.getElementById('chkShowUsbDebug')?.checked;
    this.refreshConditionalTabs();
    this.log(`USB 调试选项已${this.showUsbDebug ? '显示' : '隐藏'}。`);
  },

  setLanguage(lang, opts = {}) {
    const next = lang === 'en' ? 'en' : 'zh';
    this.language = next;
    applyLanguage(next);
    if (opts.persist !== false) {
      try { localStorage.setItem('ch552.lang', next); } catch (err) {}
    }
    if (!opts.silent) {
      this.log(next === 'zh' ? '界面语言已切换为中文。' : 'UI language switched to English.');
    }
    if (!this.busy) {
      document.getElementById('progressText').textContent = next === 'en' ? 'Ready (Idle)' : '就绪 (Idle)';
      document.getElementById('speedInstantLabel').textContent = next === 'en' ? 'Now: 0.0 KiB/s' : '瞬时: 0.0 KiB/s';
      document.getElementById('speedAvgLabel').textContent = next === 'en' ? 'Avg: 0.0' : '均值: 0.0';
    }
    const chipModal = document.getElementById('chipModal');
    if (chipModal && !chipModal.classList.contains('hidden')) {
      this.renderChipDatabaseList();
    }
  },

  toggleDropdown(id) {
    const el = document.getElementById(id);
    const hidden = el.classList.contains('hidden');
    this.closeDropdowns();
    if (hidden) el.classList.remove('hidden');
  },

  closeDropdowns() {
    document.getElementById('writeMenu').classList.add('hidden');
    document.getElementById('lockMenu').classList.add('hidden');
    document.getElementById('modeMenu')?.classList.add('hidden');
  },

  openChipSearchModal() {
    document.getElementById('chipModal').classList.remove('hidden');
    this.renderChipDatabaseList();
    document.getElementById('chipModalFilter').focus();
  },

  closeChipSearchModal() {
    document.getElementById('chipModal').classList.add('hidden');
  },

  renderChipDatabaseList() {
    const q = document.getElementById('chipModalFilter').value.trim().toLowerCase();
    const cat = document.getElementById('chipModalCategory').value;
    const container = document.getElementById('chipDbListContainer');

    const filtered = CHIP_DATABASE.filter(c => {
      if (cat !== 'ALL' && c.type !== cat) return false;
      const jedecHex = c.jedec ? c.jedec.toString(16).toLowerCase() : '';
      const aliasHit = (c.aliases || []).some(name => name.toLowerCase().includes(q));
      if (q && !c.name.toLowerCase().includes(q) && !c.vendor.toLowerCase().includes(q) && !jedecHex.includes(q) && !aliasHit) return false;
      return true;
    });

    const count = document.getElementById('chipDbCount');
    if (count) {
      count.textContent = this.language === 'en'
        ? `Showing ${filtered.length} / ${CHIP_DATABASE.length} parts`
        : `显示 ${filtered.length} / ${CHIP_DATABASE.length} 个型号`;
    }

    container.innerHTML = filtered.map(c => {
      const badge = c.type === 'I2C'
        ? '<span class="px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 font-semibold">I2C 24Cxx</span>'
        : (c.type === 'SPI_NOR'
          ? '<span class="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-semibold">SPI NOR</span>'
          : '<span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold">SPI NAND</span>');

      return `
        <div onclick="app.pickChipFromModal('${c.name}')" class="px-4 py-2.5 hover:bg-blue-50 cursor-pointer flex items-center justify-between transition">
          <div class="flex items-center gap-3">
            ${badge}
            <div>
              <div class="font-bold text-slate-800">${c.name}</div>
              <div class="text-[11px] text-slate-500">${this.language === 'en' ? 'Vendor' : '厂商'}: ${c.vendor} ${c.jedec ? `| JEDEC: 0x${c.jedec.toString(16).toUpperCase()}` : ''}</div>
            </div>
          </div>
          <div class="text-right mono text-slate-600">
            <div class="font-semibold">${this.formatBits(c.size)} (${this.formatByteSize(c.size)})</div>
            <div class="text-[11px] text-slate-400">Page: ${c.page}B ${c.oob ? `+ OOB ${c.oob}B` : ''}</div>
          </div>
        </div>
      `;
    }).join('');
  },

  pickChipFromModal(name) {
    const chip = CHIP_DATABASE.find(c => c.name === name);
    if (chip) {
      this.selectChipPreset(chip);
      this.closeChipSearchModal();
    }
  },

  async searchDatasheet() {
    // No external search host is baked in. Copy the model so it can be looked
    // up in an offline datasheet library or a user-provided service.
    const model = this.currentChip.name.split('[')[0].trim();
    try {
      await navigator.clipboard.writeText(model);
      this.log(`已复制芯片型号 "${model}"，可在本地数据手册库中检索。`);
    } catch (err) {
      this.log(`芯片型号: ${model}（剪贴板不可用，请手动复制）`);
    }
  }
});
