import { ProgrammerApp } from './core.js?v=20261115y';

// Virtual-scroll hex editor and checksum helpers.
Object.assign(ProgrammerApp.prototype, {
  setupHexVirtualScroll() {
    const buf = this.activeBuffer;
    const totalRows = Math.ceil(buf.length / 16);
    const logicalHeight = totalRows * this.rowHeight;
    // Chrome caps a single element's height at ~33.5M px. Keep the phantom
    // below that and compress the scroll mapping for larger buffers so every
    // row stays reachable (a hard cap used to make the tail unreachable).
    const maxCssHeight = 30000000;
    this.hexPhantomHeight = Math.min(logicalHeight, maxCssHeight);
    this.hexScrollScale = logicalHeight > this.hexPhantomHeight
      ? logicalHeight / this.hexPhantomHeight
      : 1;
    document.getElementById('hexPhantomHeight').style.height = `${this.hexPhantomHeight}px`;
    this.renderVisibleHexRows();
  },

  onHexScroll() {
    this.renderVisibleHexRows();
  },

  renderVisibleHexRows() {
    const container = document.getElementById('hexScrollContainer');
    const visibleBox = document.getElementById('hexVisibleRows');
    if (!container || !visibleBox) return;

    const buf = this.activeBuffer;
    const totalRows = Math.ceil(buf.length / 16);
    const header = document.getElementById('hexHeader');
    const headerH = header?.offsetHeight || 0;
    const phantomH = this.hexPhantomHeight || Math.min(totalRows * this.rowHeight, 30000000);
    const scale = this.hexScrollScale || 1;
    const scrollTop = container.scrollTop;
    const viewHeight = container.clientHeight || 400;

    // Map the (possibly compressed) scrollbar position back to the row space.
    const logicalTop = headerH + Math.max(0, scrollTop - headerH) * scale;

    const overscan = 3;
    // In compressed mode one viewport covers `viewHeight * scale` logical px.
    const rowsNeeded = Math.ceil((viewHeight * scale) / this.rowHeight) + overscan * 2;
    let firstRow = Math.max(0, Math.floor(logicalTop / this.rowHeight) - overscan);
    firstRow = Math.min(firstRow, Math.max(0, totalRows - rowsNeeded));
    const lastRow = Math.min(totalRows, firstRow + rowsNeeded);

    // Draw the window at its compressed position, clamped so the rendered
    // block never extends past the phantom (otherwise the scroll height would
    // creep on every re-render).
    const blockHeight = (lastRow - firstRow) * this.rowHeight;
    let cssTop = (firstRow * this.rowHeight) / scale;
    cssTop = Math.max(0, Math.min(cssTop, Math.max(0, phantomH - blockHeight)));

    visibleBox.style.top = `${headerH}px`;
    visibleBox.style.transform = `translateY(${cssTop}px)`;

    const mismatchSet = this.activeViewTab === 'oob' ? this.oobMismatchSet : this.mismatchSet;
    let html = '';
    for (let r = firstRow; r < lastRow; r++) {
      const rowAddr = r * 16;
      const addrHex = '0x' + rowAddr.toString(16).padStart(8, '0').toUpperCase();

      let hexCols = '';
      let asciiCols = '';

      for (let c = 0; c < 16; c++) {
        const idx = rowAddr + c;
        const extraMargin = c === 8 ? 'ml-1' : '';
        if (idx < buf.length) {
          const b = buf[idx];
          const bHex = b.toString(16).padStart(2, '0').toUpperCase();
          const isSel = idx === this.selectedOffset ? 'selected' : '';
          const isMismatch = mismatchSet.has(idx) ? 'mismatch' : '';
          const isMod = (!isMismatch && this.modifiedSet.has(idx)) ? 'modified' : '';
          const ch = (b >= 32 && b <= 126) ? this.escapeHtml(String.fromCharCode(b)) : '.';

          hexCols += `<span onclick="app.selectByte(${idx})" class="hex-cell ${extraMargin} ${isSel} ${isMismatch} ${isMod}">${bHex}</span>`;
          asciiCols += `<span onclick="app.selectByte(${idx})" class="ascii-cell ${isSel} ${isMod}">${ch}</span>`;
        } else {
          hexCols += `<span class="hex-cell ${extraMargin}">  </span>`;
          asciiCols += `<span class="ascii-cell"> </span>`;
        }
      }

      html += `
        <div class="flex items-center h-[21px] border-b border-slate-100 hover:bg-slate-50/90">
          <div class="w-28 shrink-0 bg-[#9499a1] text-white px-1.5 mr-2 rounded-xs font-semibold text-[11px] leading-[17px]">${addrHex}</div>
          <div class="flex items-center gap-1 mr-4 text-slate-800">${hexCols}</div>
          <div class="pl-2 border-l border-slate-200 text-slate-600">${asciiCols}</div>
        </div>
      `;
    }
    visibleBox.innerHTML = html;
  },

  escapeHtml(ch) {
    if (ch === '&') return '&amp;';
    if (ch === '<') return '&lt;';
    if (ch === '>') return '&gt;';
    if (ch === '"') return '&quot;';
    return ch;
  },

  selectByte(idx) {
    this.selectedOffset = idx;
    this.nibbleIndex = 0;
    this.renderVisibleHexRows();
    this.updateCursorStats(false);
  },

  gotoAddress(targetAddr = null) {
    const buf = this.activeBuffer;
    const addr = targetAddr !== null
      ? targetAddr
      : parseInt(document.getElementById('gotoAddrInput').value.trim().replace(/^0x/i, ''), 16);
    if (isNaN(addr) || addr < 0 || addr >= buf.length) {
      this.log(`地址越界: 有效范围为 0x00000000 ~ 0x${(buf.length - 1).toString(16).toUpperCase()}`);
      return;
    }
    this.selectedOffset = addr;
    const row = Math.floor(addr / 16);
    const scale = this.hexScrollScale || 1;
    document.getElementById('hexScrollContainer').scrollTop =
      Math.max(0, (row * this.rowHeight) / scale - 63);
    this.renderVisibleHexRows();
    this.updateCursorStats(false);
  },

  searchInBuffer() {
    const q = document.getElementById('searchHexInput').value.trim();
    if (!q) return;
    const buf = this.activeBuffer;
    let pattern = [];
    if (/^[0-9a-fA-F\s]+$/.test(q) && q.replace(/\s+/g, '').length % 2 === 0) {
      const clean = q.replace(/\s+/g, '');
      for (let i = 0; i < clean.length; i += 2) pattern.push(parseInt(clean.substr(i, 2), 16));
    } else {
      pattern = Array.from(new TextEncoder().encode(q));
    }
    if (!pattern.length) return;

    const start = (this.selectedOffset + 1) % buf.length;
    const searchLimit = 32 * 1024 * 1024;
    if (buf.length > searchLimit) {
      this.log(`搜索范围限制为前 ${this.formatByteSize(searchLimit)}（缓冲区共 ${this.formatByteSize(buf.length)}）`);
    }
    const maxScan = Math.min(buf.length, searchLimit);
    for (let i = 0; i < maxScan; i++) {
      const idx = (start + i) % buf.length;
      if (idx + pattern.length > buf.length) continue;
      let match = true;
      for (let j = 0; j < pattern.length; j++) {
        if (buf[idx + j] !== pattern[j]) { match = false; break; }
      }
      if (match) {
        this.gotoAddress(idx);
        this.log(`在地址 0x${idx.toString(16).padStart(8, '0').toUpperCase()} 处找到匹配内容。`);
        return;
      }
    }
    this.log(`未找到匹配内容: "${q}"（已搜索 ${this.formatByteSize(maxScan)}）`);
  },

  updateCursorStats(recalcSummary = true) {
    document.getElementById('lblCursorAddr').textContent =
      '0x' + this.selectedOffset.toString(16).padStart(8, '0').toUpperCase();
    if (recalcSummary) {
      // Keep the status-bar CRC cheap: it only covers the first 16 MB. Mark it
      // with '*' when the buffer is larger; the "full checksum" button covers
      // the whole buffer.
      const crcLimit = 16 * 1024 * 1024;
      const crc = this.computeCrc32(this.mainBuffer);
      const crcEl = document.getElementById('lblCrc32');
      const partial = this.mainBuffer.length > crcLimit;
      crcEl.textContent = crc.toString(16).padStart(8, '0').toUpperCase() + (partial ? '*' : '');
      crcEl.title = partial
        ? `CRC32 仅计算前 ${this.formatByteSize(crcLimit)}，完整值请点「计算全片校验和」`
        : 'CRC32';

      // Sample non-0xFF usage
      let nonFF = 0;
      const step = Math.max(1, Math.floor(this.mainBuffer.length / 262144));
      let totalSampled = 0;
      for (let i = 0; i < this.mainBuffer.length; i += step) {
        totalSampled++;
        if (this.mainBuffer[i] !== 0xFF) nonFF++;
      }
      const pct = ((nonFF / Math.max(1, totalSampled)) * 100).toFixed(1);
      document.getElementById('lblUsagePct').textContent = `${pct}%`;
    }
  },

  ensureCrcTable() {
    if (this.crcTable) return this.crcTable;
    this.crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      this.crcTable[i] = c >>> 0;
    }
    return this.crcTable;
  },

  computeCrc32(buf, limit = 16 * 1024 * 1024) {
    const table = this.ensureCrcTable();
    let crc = 0xFFFFFFFF;
    const end = Math.min(buf.length, limit);
    for (let i = 0; i < end; i++) {
      crc = table[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  },

  async calcFullChecksums() {
    const buf = this.mainBuffer;
    const table = this.ensureCrcTable();
    let crc = 0xFFFFFFFF;
    let nonFF = 0;
    const chunk = 8 * 1024 * 1024;
    try {
      for (let off = 0; off < buf.length; off += chunk) {
        const end = Math.min(buf.length, off + chunk);
        for (let i = off; i < end; i++) {
          const b = buf[i];
          crc = table[(crc ^ b) & 0xFF] ^ (crc >>> 8);
          if (b !== 0xFF) nonFF++;
        }
        if (off && off % (128 * 1024 * 1024) === 0) {
          this.log(`校验和计算中... ${Math.floor((off / buf.length) * 100)}%`);
          await new Promise(r => setTimeout(r));
        }
      }
      const crcHex = ((crc ^ 0xFFFFFFFF) >>> 0).toString(16).padStart(8, '0').toUpperCase();

      let sha1Hex = 'N/A';
      try {
        if (buf.length > 64 * 1024 * 1024) this.log('正在计算 SHA-1（大缓冲区需要数秒）...');
        const hashBuf = await crypto.subtle.digest('SHA-1', buf);
        sha1Hex = Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
      } catch (e) {
        sha1Hex = `不可用 (${e.name || 'error'})`;
      }
      this.log(`全片统计: 总长=${buf.length.toLocaleString()} B | 非0xFF有效字节=${nonFF.toLocaleString()} B (${((nonFF / Math.max(1, buf.length)) * 100).toFixed(2)}%) | CRC32=0x${crcHex} | SHA1=${sha1Hex}`);
    } catch (err) {
      this.log(`校验和计算失败: ${err.message}`);
    }
  }
});
