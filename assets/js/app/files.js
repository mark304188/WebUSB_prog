import { ProgrammerApp } from './core.js?v=20261211e';

// File load/save, buffer fill and Intel HEX parsing.
Object.assign(ProgrammerApp.prototype, {
  clearBufferPrompt() {
    document.getElementById('fillModal').classList.remove('hidden');
  },

  fillBuffer(mode) {
    document.getElementById('fillModal').classList.add('hidden');
    const buf = this.activeBuffer;
    if (mode === 'RANDOM') {
      for (let i = 0; i < buf.length; i++) {
        buf[i] = (Math.imul(i, 1664525) + 1013904223) & 0xFF;
      }
      this.log(`已使用伪随机测试数列填充当前缓冲区 (${buf.length.toLocaleString()} 字节)。`);
    } else {
      buf.fill(mode);
      this.log(`已将当前缓冲区 (${buf.length.toLocaleString()} 字节) 填充为 0x${mode.toString(16).padStart(2, '0').toUpperCase()}。`);
    }
    this.modifiedSet.clear();
    this.mismatchSet.clear();
    this.oobMismatchSet.clear();
    this.renderVisibleHexRows();
    this.updateCursorStats(true);
  },

  fillTestPattern() {
    const hdr = new TextEncoder().encode(`CH552-FULLSPEED-TEST [${this.currentChip.name}] `);
    for (let i = 0; i < this.mainBuffer.length; i++) {
      this.mainBuffer[i] = i < hdr.length ? hdr[i] : ((i ^ (i >> 8)) & 0xFF);
    }
    this.modifiedSet.clear();
    this.mismatchSet.clear();
    this.oobMismatchSet.clear();
    this.renderVisibleHexRows();
    this.updateCursorStats(true);
    this.log(`已生成全片测试固件数据 (${this.mainBuffer.length.toLocaleString()} B, CRC32=${document.getElementById('lblCrc32').textContent})。`);
  },

  async loadFile(file) {
    const ab = await file.arrayBuffer();
    let raw = new Uint8Array(ab);
    if (file.name.toLowerCase().endsWith('.hex') || raw[0] === 0x3A) {
      try {
        raw = this.parseIntelHex(new TextDecoder().decode(raw));
        this.log(`已自动解析 Intel HEX 文件格式: ${file.name}`);
      } catch (e) {}
    }
    this.mainBuffer.fill(0xFF);
    const copyLen = Math.min(raw.length, this.mainBuffer.length);
    this.mainBuffer.set(raw.subarray(0, copyLen), 0);
    this.modifiedSet.clear();
    this.mismatchSet.clear();
    this.oobMismatchSet.clear();
    this.renderVisibleHexRows();
    this.updateCursorStats(true);
    this.log(`已载入文件 "${file.name}": 文件大小=${raw.length.toLocaleString()} B, 写入缓冲区=${copyLen.toLocaleString()} B, CRC32=${document.getElementById('lblCrc32').textContent}`);
  },

  parseIntelHex(text) {
    const out = new Uint8Array(this.mainBuffer.length);
    out.fill(0xFF);
    let base = 0, max = 0;
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith(':')) continue;
      const cnt = parseInt(line.substr(1, 2), 16);
      const addr = parseInt(line.substr(3, 4), 16);
      const type = parseInt(line.substr(7, 2), 16);
      if (type === 0x00) {
        for (let i = 0; i < cnt; i++) {
          const idx = base + addr + i;
          if (idx < out.length) {
            out[idx] = parseInt(line.substr(9 + i * 2, 2), 16);
            if (idx + 1 > max) max = idx + 1;
          }
        }
      } else if (type === 0x04) {
        base = parseInt(line.substr(9, 4), 16) << 16;
      } else if (type === 0x01) break;
    }
    return out.subarray(0, max || out.length);
  },

  saveBufferToFile() {
    const buf = this.activeBuffer;
    const blob = new Blob([buf], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeName = this.currentChip.name.replace(/[^a-zA-Z0-9_-]/g, '_');
    a.href = url;
    a.download = `${safeName}_${this.activeViewTab === 'oob' ? 'oob' : 'dump'}_${buf.length}B.bin`;
    a.click();
    URL.revokeObjectURL(url);
    this.log(`已保存缓冲区到本地文件: ${a.download}`);
  }
});
