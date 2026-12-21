import { ProgrammerApp } from './core.js?v=20261213j';
import { CHIP_DATABASE } from '../chips.js?v=20261213j';
import { CH552_CONST } from '../constants.js?v=20261213j';

// High-level read / write / erase / verify / benchmark flows.
Object.assign(ProgrammerApp.prototype, {
  resetCh341Stats() {
    if (this.driver?.stats) {
      Object.assign(this.driver.stats, {
        commands: 0, chunks: 0, shortPackets: 0, timeouts: 0, retries: 0, resets: 0, drained: 0
      });
    }
  },

  ch341Diag() {
    if (this.driverMode !== 'ch341' || !this.driver?.stats) return '';
    const s = this.driver.stats;
    const chunk = this.formatByteSize(this.driver.readChunkBytes || 4096);
    const speed = this.driver.streamSpeed === 0 ? '400 kHz' : '2 MHz';
    return ` | CH341A 诊断: SPI=${speed}, 命令 ${s.commands}, 读取块 ${s.chunks}(${chunk}), 短包 ${s.shortPackets}, 超时 ${s.timeouts}, 重试 ${s.retries}, 恢复 ${s.resets}`;
  },

  canUseAccel() {
    if (!this.supportsAcceleration()) return false;
    if (this.accelDisabled) return false;
    if (!document.getElementById('chkUseHwAccel')?.checked) return false;
    const caps = this.driver?.caps || 0;
    return (caps & CH552_CONST.CAP_NOR_ACCEL) !== 0;
  },

  disableAccel(err) {
    if (this.accelDisabled) return;
    this.accelDisabled = true;
    this.log(`硬件加速不可用 (${err.message})，本次操作改用通用 SPI 路径（较慢但兼容）`);
  },

  /**
   * Everything an aborted accelerator command leaves behind: a burst still
   * in the OUT pipe, replies belonging to mis-parsed frames, possibly a
   * latched CS and a flash that is still busy.  Reset the pipes, report what
   * the firmware was doing, then wait for the chip to go idle so the generic
   * fallback starts from a clean state.
   */
  async recoverAccelLink(label, err, elapsedMs) {
    this.log(`${label} (耗时 ${(elapsedMs / 1000).toFixed(2)} s): ${err.message}`);
    const dump = (tag, s) => {
      if (!s) return;
      this.log(`固件诊断${tag}: cmd=0x${s.lastCmd.toString(16).padStart(2, '0')}, stage=${s.stage}, ` +
        `frameLen=${s.frameLen}, frameReady=${s.frameReady}, reply=${s.replyOff}/${s.replyLen}, ` +
        `OUT=${s.outCount}, IN=${s.inCount}, tick=${s.tick}`);
    };
    try { dump('(失败时)', await this.driver.readDiagSample()); } catch (e) {}
    const bulk = err.bulkStats || this.driver.lastBulkStats;
    if (bulk) {
      this.log(`数据阶段: ${bulk.size} B / ${bulk.chunks} 块, 命令帧→首块 ${bulk.headerGapMs.toFixed(1)} ms, ` +
        `最大块间隔 ${bulk.maxGapMs.toFixed(1)} ms, 总耗时 ${bulk.totalMs.toFixed(0)} ms`);
    }
    try {
      this.log('正在复位 USB 批量端点以重新同步链路...');
      const proto = await this.driver.resyncLink();
      this.log(`USB 链路已重新同步 (协议=v${proto})`);
      try { dump('(复位后)', await this.driver.readDiagSample()); } catch (e) {}
    } catch (e) {
      this.log(`链路重新同步失败: ${e.message}（请拔插 USB 后重试）`);
    }
    try {
      await this.pollNorWip(30000);
    } catch (e) {
      this.log(`恢复后闪存仍未就绪: ${e.message}`);
    }
  },



  async eraseRangeGeneric(addr, len) {
    for (let s = addr; s < addr + len; s += 4096) {
      if (this.abortRequested) throw new Error('用户中止擦除');
      await this.driver.streamWrite([0x20, (s >>> 16) & 0xFF, (s >>> 8) & 0xFF, s & 0xFF], null, { wren: true });
      await this.pollNorWip(30000, { requireStart: true });
    }
  },

  /**
   * Wait for a long erase command without hammering the USB pipe: poll once,
   * then back off geometrically.  pollNorWip() costs three transfers per
   * round trip (~1.5 ms), which is 30+ extra round trips for a 400 ms block
   * erase and would dominate the erase time.
   */
  async waitNorEraseDone(label, opts = {}) {
    const { timeoutMs = 60000, firstMs = 100, maxStepMs = 250 } = opts;
    const t0 = performance.now();
    let step = firstMs;
    let seen = false;
    for (;;) {
      await this.driver.setCs(0);
      const rx = await this.driver.spiXfer([0x05, 0x00]);
      await this.driver.setCs(1);
      const sr = rx[1];
      const elapsed = performance.now() - t0;
      if ((sr & 0x01) === 0) {
        if (!seen) {
          if (elapsed > 500) {
            throw new Error(`${label}未生效: WIP 未置位 (SR1=0x${sr.toString(16).padStart(2, '0')}, 写保护或命令被忽略)`);
          }
          await new Promise(r => setTimeout(r, firstMs));
          continue;
        }
        return;
      }
      seen = true;
      if (this.abortRequested) throw new Error(`用户中止${label}`);
      if (elapsed > timeoutMs) {
        throw new Error(`${label}超时 (${timeoutMs} ms, SR1=0x${sr.toString(16).padStart(2, '0')})`);
      }
      await new Promise(r => setTimeout(r, step));
      step = Math.min(step * 2, maxStepMs);
    }
  },

  /**
   * Erase with 64 KiB block erase (D8h) where the range allows it: one block
   * erase is ~2.5x faster than 16 sector erases on this class of chip.  The
   * head/tail that is not block aligned stays sector-wise.
   */
  async eraseRangeBlockwise(addr, len) {
    let at = addr;
    let left = len;
    const sector = async () => {
      await this.driver.streamWrite([0x20, (at >>> 16) & 0xFF, (at >>> 8) & 0xFF, at & 0xFF], null, { wren: true });
      await this.waitNorEraseDone('扇区擦除', { firstMs: 10, maxStepMs: 25, timeoutMs: 30000 });
      at += 4096;
      left -= 4096;
    };
    while (left > 0 && (at & 0xFFFF) !== 0) await sector();
    while (left >= 65536) {
      if (this.abortRequested) throw new Error('用户中止擦除');
      await this.driver.streamWrite([0xD8, (at >>> 16) & 0xFF, (at >>> 8) & 0xFF, at & 0xFF], null, { wren: true });
      // Poll tightly: a poll costs ~1.5 ms, while backing off too far adds
      // its own delay to every one of the 128 blocks of a full erase.
      await this.waitNorEraseDone('64 KiB 块擦除', { firstMs: 25, maxStepMs: 50, timeoutMs: 60000 });
      at += 65536;
      left -= 65536;
    }
    while (left > 0) await sector();
  },

  /**
   * Read back an erased block.  Without this an erase that the chip never
   * started still reports success (WIP simply never rises), which is how
   * "擦除成功" could leave the array untouched.  Both ends of the block are
   * probed so a skipped sector at either end is caught as well.
   */
  async readNorProbe(addr, count = 32) {
    return this.driver.streamRead([0x03, (addr >>> 16) & 0xFF, (addr >>> 8) & 0xFF, addr & 0xFF], count);
  },

  async assertErased(addr, len) {
    const spots = len > 64 ? [addr, addr + len - 32] : [addr];
    for (const at of spots) {
      const hex = (data) => Array.from(data.subarray(0, 8)).map(b => b.toString(16).padStart(2, '0')).join(' ');
      let data = await this.readNorProbe(at);
      if (data.every(b => b === 0xFF)) continue;
      this.log(`擦除后 @0x${at.toString(16).padStart(6, '0')} 仍有非 FF 数据 (${hex(data)})，等芯片空闲后复查...`);
      await this.pollNorWip(30000);
      data = await this.readNorProbe(at);
      if (data.every(b => b === 0xFF)) continue;
      throw new Error(`擦除后数据非 FF @0x${at.toString(16).padStart(6, '0')} (${hex(data)} ...)`);
    }
  },

  async programBurstGeneric(addr, slice) {
    for (let pOff = 0; pOff < slice.length; pOff += 256) {
      if (this.abortRequested) throw new Error('用户中止写入');
      const curAddr = addr + pOff;
      const pageSlice = slice.subarray(pOff, Math.min(pOff + 256, slice.length));
      await this.driver.streamWrite([0x02, (curAddr >>> 16) & 0xFF, (curAddr >>> 8) & 0xFF, curAddr & 0xFF], pageSlice, { wren: true });
      await this.pollNorWip();
    }
  },

  /** Chip erase (C7h): WREN + one command, the die erases itself. */
  async chipEraseGeneric() {
    await this.driver.streamWrite([0xC7], null, { wren: true });
    await this.waitNorEraseDone('全片擦除 (C7h)', { firstMs: 250, maxStepMs: 1000, timeoutMs: 300000 });
  },

  /**
   * Erase SPI NOR with the chip-erase command (C7h): a single WREN + C7h wipes
   * the whole die, so every erase is a full-chip erase at the command level.
   * If the part does not accept C7h, fall back to 64 KiB block erase (D8h)
   * over the requested range with 4 KiB sectors for the head/tail, then to the
   * firmware's sector erase, then to plain per-sector SPI writes.
   */
  async eraseNorRange(total, onBlock = null) {
    await this.applySpiConfig();
    await this.ensureNorWritable('擦除');
    const t0 = performance.now();
    this.log('擦除命令: Chip Erase (C7h, WREN + C7h, 整片)');
    try {
      await this.chipEraseGeneric();
      await this.assertErased(0, total);
      if (onBlock) onBlock(0, total, performance.now() - t0);
      // C7h wipes the whole die, so the erased capacity is the chip size.
      return Number(this.currentChip.size) || total;
    } catch (err) {
      this.log(`Chip Erase (C7h) 未完成 (${err.message})，回退到 64 KiB 块擦除 (D8h)`);
    }

    const step = 262144;
    let accelEraseOk = this.canUseAccel();
    this.log(`擦除命令: 64 KiB 块擦除 (D8h) + 扇区补齐, 单次 ${this.formatByteSize(step)}`);
    for (let addr = 0; addr < total; addr += step) {
      if (this.abortRequested) throw new Error('用户中止擦除');
      const len = Math.min(step, total - addr);
      const tc = performance.now();
      try {
        await this.eraseRangeBlockwise(addr, len);
      } catch (err) {
        this.log(`块擦除失败 @0x${addr.toString(16).padStart(6, '0')} (${err.message})，回退到固件扇区擦除`);
        if (accelEraseOk && addr < 16777216) {
          try {
            await this.driver.norEraseAccel(addr, len);
          } catch (e2) {
            this.log(`固件扇区擦除也不可用 (${e2.message})，改用纯逐扇区擦除`);
            accelEraseOk = false;
            await this.eraseRangeGeneric(addr, len);
          }
        } else {
          await this.eraseRangeGeneric(addr, len);
        }
      }
      await this.assertErased(addr, len);
      if (onBlock) onBlock(addr, len, performance.now() - tc);
    }
    return total;
  },

  async applySpiConfig() {
    if (!this.connected) return;
    // SPI 硬件配置固定为自动满速：div=2 (12 MHz), Mode 0。
    await this.driver.setSpiCfg(2, 0);
  },

  async applyNandEccMode() {
    if (this.currentChip.type !== 'SPI_NAND') return;
    const enable = this.oobMode === 'ondie';
    if (this._nandEccState === enable) return;
    try {
      await this.driver.streamWrite([0x1F, 0xB0, enable ? 0x10 : 0x00], null);
      this._nandEccState = enable;
      this.log(`SPI NAND 片上 ECC ${enable ? '已开启 (B0h=0x10)' : '已关闭 (B0h=0x00)'}`);
    } catch (err) {
      this._nandEccState = null;
      this.log(`SPI NAND 片上 ECC 设置失败: ${err.message}`);
    }
  },

  async syncI2cConfigToDevice() {
    // 24Cxx 的 A2/A1/A0 地址脚固定接地，器件地址恒为 0x50。
    const dev7 = 0x50;
    const addrBytes = parseInt(document.getElementById('i2cAddrBytes').value, 10) || 1;
    const page = this.currentChip.page || 16;
    const blkBits = parseInt(document.getElementById('i2cBlkBits').value, 10) || 0;
    await this.driver.i2cSetCfg(dev7, addrBytes, page, blkBits);
  },

  async detectChip() {
    if (!(await this.ensureConnected())) return;
    if (this.currentChip.type === 'I2C') {
      this.log('I2C 24Cxx 不支持自动检测型号，请在型号列表中手动选择。');
      return;
    }
    try {
      if (document.getElementById('chkLowSpeedHandshake')?.checked) {
        await this.driver.setSpiCfg(8, 0); // 3MHz safe ID read
      }
      await this.driver.setCs(0);
      const rx = await this.driver.spiXfer([0x9F, 0xFF, 0xFF, 0xFF, 0xFF]);
      await this.driver.setCs(1);

      // Boost back to user selected speed (default div=2 12MHz)
      await this.applySpiConfig();

      const b1 = rx[1], b2 = rx[2], b3 = rx[3];
      const jedec24 = (b1 << 16) | (b2 << 8) | b3;
      const nandId16 = (b2 << 8) | b3;

      this.log(`JEDEC ID 原始回包: [${Array.from(rx).map(x=>x.toString(16).padStart(2,'0').toUpperCase()).join(' ')}]`);
      const matched = CHIP_DATABASE.find(c =>
            c.jedec === jedec24 || c.jedec === nandId16 ||
            (Array.isArray(c.ids) && (c.ids.includes(jedec24) || c.ids.includes(nandId16)))
          );
      if (matched) {
        this.log(`自动识别成功 -> ${matched.name} (${matched.vendor}, 容量=${this.formatByteSize(matched.size)})`);
        this.selectChipPreset(matched, false);
      } else {
        this.log(`读取到 JEDEC ID: 0x${jedec24.toString(16).toUpperCase()}`);
      }
    } catch (err) {
      this.log(`检测芯片失败: ${err.message}`);
    }
  },

  async readChip() {
    if (!(await this.ensureConnected())) return;
    if (this.busy) return;

    this.setBusy(true, '正在满速读取芯片...');
    this.resetCh341Stats();
    const t0 = performance.now();
    const total = this.mainBuffer.length;
    const { chunkBytes: configuredChunk } = this.getPipelineConfig();
    const chunkBytes = this.driverMode === 'ch341' ? Math.min(configuredChunk, 4096) : configuredChunk;

    this.log(`开始满速读取 [${this.currentChip.name}] (${total.toLocaleString()} B, 单次指令块=${this.formatByteSize(chunkBytes)})...`);

    try {
      if (this.currentChip.type === 'I2C') {
        await this.syncI2cConfigToDevice();
        const step = Math.min(chunkBytes, 16384);
        for (let addr = 0; addr < total; addr += step) {
          if (this.abortRequested) throw new Error('用户中止读取');
          const tc = performance.now();
          const len = Math.min(step, total - addr);
          const data = await this.driver.i2cRead(addr, len);
          this.mainBuffer.set(data, addr);
          this.updateProgressTelemetry(addr + len, total, t0, len, performance.now() - tc, '读取 I2C');
        }
      } else if (this.currentChip.type === 'SPI_NOR') {
        await this.applySpiConfig();
        const { use4ByteAddress: use4B } = this.getStorageOptions();
        if (use4B) await this.driver.streamWrite([0xB7], null); // EN4B

        // Stream 64KB / 128KB / 256KB per CMD_STREAM_READ with concurrent 64KB URB queue!
        for (let addr = 0; addr < total; addr += chunkBytes) {
          if (this.abortRequested) throw new Error('用户中止读取');
          const tc = performance.now();
          const len = Math.min(chunkBytes, total - addr);
          const prefix = use4B
            ? [0x13, (addr >>> 24) & 0xFF, (addr >>> 16) & 0xFF, (addr >>> 8) & 0xFF, addr & 0xFF]
            : [0x03, (addr >>> 16) & 0xFF, (addr >>> 8) & 0xFF, addr & 0xFF];
          const data = await this.driver.streamRead(prefix, len);
          this.mainBuffer.set(data, addr);
          this.updateProgressTelemetry(addr + len, total, t0, len, performance.now() - tc, '满速读 NOR');
        }
      } else if (this.currentChip.type === 'SPI_NAND') {
        await this.applySpiConfig();
        await this.applyNandEccMode();
        const geom = this.getNandGeometry();
        const { page: pageSize, oob: oobSize, stride, pages: totalPages } = geom;
        const { fastCache } = this.getStorageOptions();
        const isPhysical = this.oobMode === 'physical';

        await this.driver.nandSetCfg(pageSize, oobSize, fastCache);

        // Read 64 pages (~135 KB) per CMD_NAND_READ_PAGES command!
        const batchPages = 64;

        for (let p = 0; p < totalPages; p += batchPages) {
          if (this.abortRequested) throw new Error('用户中止读取');
          const tc = performance.now();
          const np = Math.min(batchPages, totalPages - p);
          const rawPages = await this.driver.nandReadPagesAccel(p, np, stride);

          if (isPhysical) {
            const dst = p * stride;
            const len = Math.min(np * stride, this.mainBuffer.length - dst);
            if (len > 0) this.mainBuffer.set(rawPages.subarray(0, len), dst);
          } else {
            // De-interleave Main Area and OOB Spare Area into their respective buffers.
            for (let i = 0; i < np; i++) {
              const pageIdx = p + i;
              const srcOff = i * stride;
              const mainDstOff = pageIdx * pageSize;
              if (mainDstOff < this.mainBuffer.length) {
                const copyLen = Math.min(pageSize, this.mainBuffer.length - mainDstOff);
                this.mainBuffer.set(rawPages.subarray(srcOff, srcOff + copyLen), mainDstOff);
              }
              const oobDstOff = pageIdx * oobSize;
              if (oobDstOff + oobSize <= this.oobBuffer.length) {
                this.oobBuffer.set(rawPages.subarray(srcOff + pageSize, srcOff + stride), oobDstOff);
              }
            }
          }

          const done = isPhysical
            ? Math.min(total, (p + np) * stride)
            : Math.min(total, (p + np) * pageSize);
          this.updateProgressTelemetry(done, total, t0, np * stride, performance.now() - tc, '满速读 NAND');
        }
      }

      const elapsedSec = Math.max(0.001, (performance.now() - t0) / 1000);
      const avgKib = (total / 1024) / elapsedSec;
      this.modifiedSet.clear();
      this.mismatchSet.clear();
      this.oobMismatchSet.clear();
      this.renderVisibleHexRows();
      this.updateCursorStats(true);
      this.log(`读取完成! 总计 ${total.toLocaleString()} B | 耗时 ${elapsedSec.toFixed(2)} s | 平均速度: ${avgKib.toFixed(1)} KiB/s | CRC32=${document.getElementById('lblCrc32').textContent}${this.ch341Diag()}`);
    } catch (err) {
      this.log(`读取中止: ${err.message}${this.ch341Diag()}`);
    } finally {
      this.setBusy(false);
    }
  },

  async eraseChip() {
    if (!(await this.ensureConnected())) return;
    if (this.busy) return;

    this.setBusy(true, '正在高速擦除芯片...');
    this.resetCh341Stats();
    const t0 = performance.now();
    const total = this.mainBuffer.length;

    this.log(`开始擦除芯片 [${this.currentChip.name}]...`);
    let erasedBytes = total;
    try {
      if (this.currentChip.type === 'I2C') {
        await this.syncI2cConfigToDevice();
        const ff = new Uint8Array(Math.min(4096, total));
        ff.fill(0xFF);
        for (let addr = 0; addr < total; addr += ff.length) {
          if (this.abortRequested) throw new Error('用户中止擦除');
          const tc = performance.now();
          const slice = ff.subarray(0, Math.min(ff.length, total - addr));
          await this.driver.i2cWrite(addr, slice);
          this.updateProgressTelemetry(addr + slice.length, total, t0, slice.length, performance.now() - tc, '擦除 I2C');
        }
      } else if (this.currentChip.type === 'SPI_NOR') {
        erasedBytes = await this.eraseNorRange(total, (addr, len, ms) => {
          this.updateProgressTelemetry(addr + len, total, t0, len, ms, '擦除 NOR');
        });
        this.log('擦除后已回读校验 (块首尾)；如需整片确认请再执行「空片检查」。');
      } else if (this.currentChip.type === 'SPI_NAND') {
        await this.applySpiConfig();
        // Unlock NAND block lock first (A0h = 0x00)
        await this.driver.streamWrite([0x1F, 0xA0, 0x00], null);
        const blockSize = this.currentChip.erase || 131072;
        const pageSize = this.currentChip.page || 2048;
        const pagesPerBlock = Math.floor(blockSize / pageSize);
        const totalBlocks = Math.ceil(total / blockSize);

        for (let b = 0; b < totalBlocks; b++) {
          if (this.abortRequested) throw new Error('用户中止擦除');
          const tc = performance.now();
          const pageAddr = b * pagesPerBlock;
          await this.driver.streamWrite([0xD8, (pageAddr >>> 16) & 0xFF, (pageAddr >>> 8) & 0xFF, pageAddr & 0xFF], null, { wren: true });
          await this.pollNandOip();
          this.updateProgressTelemetry(Math.min(total, (b + 1) * blockSize), total, t0, blockSize, performance.now() - tc, '块擦除 NAND');
        }
      }

      const elapsedSec = Math.max(0.001, (performance.now() - t0) / 1000);
      const speedKib = (erasedBytes / 1024) / elapsedSec;
      this.log(`芯片擦除成功! 耗时 ${elapsedSec.toFixed(2)} s | 擦除 ${this.formatByteSize(erasedBytes)} | 等效速度: ${speedKib.toFixed(1)} KiB/s${this.ch341Diag()}`);
    } catch (err) {
      this.log(`擦除失败: ${err.message}${this.ch341Diag()}`);
    } finally {
      this.setBusy(false);
    }
  },

  async writeChip() {
    if (!(await this.ensureConnected())) return;
    if (this.busy) return;

    const autoErase = document.getElementById('chkAutoErase').checked;
    const autoVerify = document.getElementById('chkAutoVerify').checked;

    if (autoErase && this.currentChip.type !== 'I2C') {
      await this.eraseChip();
      if (this.abortRequested) return;
    }

    // A failure during an earlier operation must not silently downgrade a
    // later write; give the accelerator another chance (it is asked to do one
    // command, and an abort is detected within a few ms).
    if (this.accelDisabled && document.getElementById('chkUseHwAccel')?.checked) {
      this.log('上次操作中加速路径失败过，本次写入重新尝试加速');
      this.accelDisabled = false;
    }

    // Evaluate after the (optional) erase: it may have disabled acceleration.
    let useAccel = this.canUseAccel();

    this.setBusy(true, '正在满速烧录写入...');
    this.resetCh341Stats();
    const t0 = performance.now();
    const total = this.mainBuffer.length;
    const { chunkBytes } = this.getPipelineConfig();
    const writeBurstSize = Math.min(chunkBytes, 65536); // 64 KiB burst per CMD_NOR_PROGRAM

    this.log(`开始满速烧录 [${this.currentChip.name}] (${total.toLocaleString()} B, 硬件加速=${useAccel ? 'ON' : 'OFF'}, 突发粒度=${this.formatByteSize(writeBurstSize)})...`);

    try {
      if (this.currentChip.type === 'I2C') {
        await this.syncI2cConfigToDevice();
        const step = 4096;
        for (let addr = 0; addr < total; addr += step) {
          if (this.abortRequested) throw new Error('用户中止写入');
          const tc = performance.now();
          const slice = this.mainBuffer.subarray(addr, Math.min(addr + step, total));
          await this.driver.i2cWrite(addr, slice);
          this.updateProgressTelemetry(addr + slice.length, total, t0, slice.length, performance.now() - tc, '烧录 I2C');
        }
      } else if (this.currentChip.type === 'SPI_NOR') {
        await this.applySpiConfig();
        await this.ensureNorWritable('写入');

        const use4B = this.getStorageOptions().use4ByteAddress;
        // One accelerator command per 64 KiB of image (ufprog's
        // UFSNOR_WRITE_GRANULARITY) with 4 KiB data transfers (ufprog's
        // CH552_ACCEL_CHUNK_SIZE).  A large URB stalls on some hosts and then
        // expires before the bridge has drained it - that is what made an
        // 8 MiB write fail on Windows in ufprog too; a 4 KiB transfer still
        // completes at ~1 KiB/s of link throughput, so the burst never starves.
        const pageSize = this.currentChip.page || 256;
        const accelCapable = useAccel && total > 0 && total <= 0x1000000 && !use4B;
        // Burst size is the command length handed to the bridge.  4 KiB keeps
        // one command per 16 pages: the per-page mode that worked on the
        // marginal part was 256 B, and a 64 KiB command was refused right at
        // its first page, so the length itself is the variable to pin down.
        const burst = Math.min(writeBurstSize, 4096);
        let accelLoop = accelCapable;
        let misses = 0;
        if (accelCapable) {
          this.log(`加速写入: 每 ${this.formatByteSize(burst)} 一条 CMD_NOR_PROGRAM, 数据 4 KiB 一块 (芯片若拒收则自动改为每页 ${pageSize} B 投递)`);
        } else if (useAccel) {
          this.log(`镜像 ${this.formatByteSize(total)} 超出加速命令的 24 位地址范围或需要 4 字节寻址，改用通用路径`);
        }

        let firstAccel = true;
        let lastCmdEnd = 0;
        let pagePaced = false;
        let refused = 0;
        for (let a = 0; a < total;) {
          if (this.abortRequested) throw new Error('用户中止写入');
          const step = Math.min(accelLoop ? burst : writeBurstSize, total - a);
          const tc = performance.now();
          if (accelLoop) {
            try {
              // earlyReply: capture the command's real 4-byte reply before any
              // mis-parsed data packet can replace it - `done` is what makes a
              // page-level refusal resumable.
              const diagnosing = this.debugEnabled() && a < 65536;
              // Data is handed over in 4 KiB pieces (fast) until the part
              // shows it cannot take pages that quickly; from then on one page
              // (256 B) per USB round trip paces it to ~1.2 ms/page, which is
              // the range both reference hosts run at.  Nothing here is keyed
              // on a chip model - it reacts to what the part does.
              const opts = { depth: 1, earlyReply: true, chunkSize: pagePaced ? pageSize : 4096 };
              if (diagnosing) {
                const gap = lastCmdEnd ? (performance.now() - lastCmdEnd) : 0;
                this.log(`  加速 @0x${a.toString(16).padStart(6, '0')}: 距上一条命令 ${gap.toFixed(1)} ms`);
                opts.trace = (m) => this.log(`  加速 @0x${a.toString(16).padStart(6, '0')}: ${m}`);
              }
              firstAccel = false;
              await this.driver.norProgramAccel(a, this.mainBuffer.subarray(a, a + step), null, opts);
              misses = 0;
              lastCmdEnd = performance.now();
              this.updateProgressTelemetry(a + step, total, t0, step, performance.now() - tc, '满速写 NOR');
              a += step;
              continue;
            } catch (err) {
              const done = Number(err.done) || 0;
              if (done > 0 && done < step) {
                // The part refused one page inside this command, but the pages
                // before it are written: resume right after them.  This adapts
                // to how many pages a part tolerates without any per-chip rule
                // - a part that never refuses simply keeps full bursts.
                if (!pagePaced) {
                  pagePaced = true;
                  this.log('该芯片在连续页编程下拒收一页 → 之后改为每页一次数据投递（约 1.2 ms/页，与参考上位机同量级）');
                }
                refused++;
                if (this.debugEnabled() && misses <= 8) {
                  this.log(`0x${a.toString(16).padStart(6, '0')} 写入 ${done} B 后芯片拒收一页，从 0x${(a + done).toString(16).padStart(6, '0')} 续写 (${misses})`);
                }
                a += done;
                // The bridge chews the rest of the aborted burst as commands and
                // leaves one stale reply queued.  A full resync (which ends with
                // a PING round trip behind those packets) waits for that to
                // finish and consumes the stale reply, so the next command's
                // early reply read is the real one.
                try {
                  await this.driver.resyncLink();
                } catch (e) {
                  this.log(`续写前重新同步失败: ${e.message}`);
                }
                continue;
              }
              if (this.debugEnabled() && err.reply) this.log(`加速命令原始回复: [${err.reply}]`);
              await this.recoverAccelLink(`NOR 加速写入失败 (完成 ${done}B)`, err, performance.now() - tc);
              if (++misses <= 3) {
                if (this.debugEnabled()) this.log(`该命令未写入任何数据，20 ms 后重试 (${misses}/3)`);
                await new Promise(r => setTimeout(r, 20));
                continue;
              }
              this.disableAccel(err);
              accelLoop = false;
              this.log(`连续无进展，剩余 ${this.formatByteSize(total - a)} 改用通用路径`);
            }
          }
          await this.programBurstGeneric(a, this.mainBuffer.subarray(a, a + step));
          this.updateProgressTelemetry(a + step, total, t0, step, performance.now() - tc, '满速写 NOR');
          a += step;
        }
        if (refused && !this.debugEnabled()) {
          this.log(`加速写入完成: 芯片共拒收 ${refused} 次页编程，已自动按页节流（开启「详细调试日志」可看逐条记录）`);
        }
      } else if (this.currentChip.type === 'SPI_NAND') {
        await this.applySpiConfig();
        await this.applyNandEccMode();
        const geom = this.getNandGeometry();
        const { page: pageSize, oob: oobSize, stride, pages: totalPages } = geom;
        const { fastCache } = this.getStorageOptions();
        const isPhysical = this.oobMode === 'physical';
        const useOob = this.oobMode === 'separate';

        await this.driver.nandSetCfg(pageSize, oobSize, fastCache);
        const batchPages = 32; // 32 pages (~67.5 KB) per burst

        for (let p = 0; p < totalPages; p += batchPages) {
          if (this.abortRequested) throw new Error('用户中止写入');
          const tc = performance.now();
          const np = Math.min(batchPages, totalPages - p);
          const burstBuf = new Uint8Array(np * stride);
          burstBuf.fill(0xFF);

          if (isPhysical) {
            const src = p * stride;
            const len = Math.min(np * stride, this.mainBuffer.length - src);
            if (len > 0) burstBuf.set(this.mainBuffer.subarray(src, src + len), 0);
          } else {
            for (let i = 0; i < np; i++) {
              const pageIdx = p + i;
              const mainOff = pageIdx * pageSize;
              const copyLen = Math.min(pageSize, Math.max(0, total - mainOff));
              if (copyLen > 0) {
                burstBuf.set(this.mainBuffer.subarray(mainOff, mainOff + copyLen), i * stride);
              }
              if (useOob) {
                const oobOff = pageIdx * oobSize;
                if (oobOff + oobSize <= this.oobBuffer.length) {
                  burstBuf.set(this.oobBuffer.subarray(oobOff, oobOff + oobSize), i * stride + pageSize);
                }
              }
              // ondie: leave the OOB area as 0xFF; the NAND controller
              // generates ECC into the spare area.
            }
          }

          await this.driver.nandProgramPagesAccel(p, np, burstBuf);
          const done = isPhysical
            ? Math.min(total, (p + np) * stride)
            : Math.min(total, (p + np) * pageSize);
          this.updateProgressTelemetry(done, total, t0, np * stride, performance.now() - tc, '满速写 NAND');
        }
      }

      const elapsedSec = Math.max(0.001, (performance.now() - t0) / 1000);
      const avgKib = (total / 1024) / elapsedSec;
      this.modifiedSet.clear();
      this.renderVisibleHexRows();
      this.log(`烧录写入成功! 总计 ${total.toLocaleString()} B | 耗时 ${elapsedSec.toFixed(2)} s | 平均写速: ${avgKib.toFixed(1)} KiB/s${this.ch341Diag()}`);
    } catch (err) {
      this.log(`写入失败: ${err.message}${this.ch341Diag()}`);
      this.setBusy(false);
      return;
    }

    this.setBusy(false);
    if (autoVerify && !this.abortRequested) {
      await this.verifyChip();
    }
  },

  async verifyChip() {
    if (!(await this.ensureConnected())) return;
    if (this.busy) return;

    this.setBusy(true, '正在满速校验芯片数据...');
    this.resetCh341Stats();
    const t0 = performance.now();
    const total = this.mainBuffer.length;
    const { chunkBytes: configuredChunk } = this.getPipelineConfig();
    const chunkBytes = this.driverMode === 'ch341' ? Math.min(configuredChunk, 4096) : configuredChunk;
    this.mismatchSet.clear();
    this.oobMismatchSet.clear();

    this.log(`开始满速校验 [${this.currentChip.name}] (${total.toLocaleString()} B)...`);
    try {
      let diffCount = 0;
      let mainDiffCount = 0;
      let oobDiffCount = 0;
      let firstDiffAddr = -1;
      let firstOobDiffAddr = -1;
      let firstChipVal = 0, firstBufVal = 0;
      let firstOobChipVal = 0, firstOobBufVal = 0;

      if (this.currentChip.type === 'I2C') {
        await this.syncI2cConfigToDevice();
        const step = 16384;
        for (let addr = 0; addr < total; addr += step) {
          if (this.abortRequested) throw new Error('用户中止校验');
          const tc = performance.now();
          const len = Math.min(step, total - addr);
          const data = await this.driver.i2cRead(addr, len);
          for (let i = 0; i < len; i++) {
            if (data[i] !== this.mainBuffer[addr + i]) {
              diffCount++;
              if (this.mismatchSet.size < 512) this.mismatchSet.add(addr + i);
              if (firstDiffAddr < 0) {
                firstDiffAddr = addr + i;
                firstChipVal = data[i];
                firstBufVal = this.mainBuffer[addr + i];
              }
            }
          }
          this.updateProgressTelemetry(addr + len, total, t0, len, performance.now() - tc, '校验 I2C');
        }
      } else if (this.currentChip.type === 'SPI_NOR') {
        await this.applySpiConfig();
        for (let addr = 0; addr < total; addr += chunkBytes) {
          if (this.abortRequested) throw new Error('用户中止校验');
          const tc = performance.now();
          const len = Math.min(chunkBytes, total - addr);
          const data = await this.driver.streamRead([0x03, (addr >>> 16) & 0xFF, (addr >>> 8) & 0xFF, addr & 0xFF], len);
          for (let i = 0; i < len; i++) {
            if (data[i] !== this.mainBuffer[addr + i]) {
              diffCount++;
              if (this.mismatchSet.size < 512) this.mismatchSet.add(addr + i);
              if (firstDiffAddr < 0) {
                firstDiffAddr = addr + i;
                firstChipVal = data[i];
                firstBufVal = this.mainBuffer[addr + i];
              }
            }
          }
          this.updateProgressTelemetry(addr + len, total, t0, len, performance.now() - tc, '满速校验 NOR');
        }
      } else if (this.currentChip.type === 'SPI_NAND') {
        await this.applySpiConfig();
        await this.applyNandEccMode();
        const geom = this.getNandGeometry();
        const { page: pageSize, oob: oobSize, stride, pages: totalPages } = geom;
        const { fastCache } = this.getStorageOptions();
        const isPhysical = this.oobMode === 'physical';
        await this.driver.nandSetCfg(pageSize, oobSize, fastCache);

        const batchPages = 64;
        for (let p = 0; p < totalPages; p += batchPages) {
          if (this.abortRequested) throw new Error('用户中止校验');
          const tc = performance.now();
          const np = Math.min(batchPages, totalPages - p);
          const rawPages = await this.driver.nandReadPagesAccel(p, np, stride);

          if (isPhysical) {
            for (let i = 0; i < np; i++) {
              const physOff = (p + i) * stride;
              const srcOff = i * stride;
              const checkLen = Math.min(stride, total - physOff);
              for (let b = 0; b < checkLen; b++) {
                if (rawPages[srcOff + b] !== this.mainBuffer[physOff + b]) {
                  diffCount++;
                  mainDiffCount++;
                  if (this.mismatchSet.size < 512) this.mismatchSet.add(physOff + b);
                  if (firstDiffAddr < 0) {
                    firstDiffAddr = physOff + b;
                    firstChipVal = rawPages[srcOff + b];
                    firstBufVal = this.mainBuffer[physOff + b];
                  }
                }
              }
            }
          } else {
            for (let i = 0; i < np; i++) {
              const pageOff = (p + i) * pageSize;
              const srcOff = i * stride;
              const checkLen = Math.min(pageSize, total - pageOff);
              for (let b = 0; b < checkLen; b++) {
                if (rawPages[srcOff + b] !== this.mainBuffer[pageOff + b]) {
                  diffCount++;
                  mainDiffCount++;
                  if (this.mismatchSet.size < 512) this.mismatchSet.add(pageOff + b);
                  if (firstDiffAddr < 0) {
                    firstDiffAddr = pageOff + b;
                    firstChipVal = rawPages[srcOff + b];
                    firstBufVal = this.mainBuffer[pageOff + b];
                  }
                }
              }

              // Independent OOB mode: OOB is user-managed, so verify it too.
              if (this.oobMode === 'separate') {
                for (let b = 0; b < oobSize; b++) {
                  const oobOff = (p + i) * oobSize + b;
                  const srcOob = srcOff + pageSize + b;
                  if (oobOff >= this.oobBuffer.length) break;
                  if (rawPages[srcOob] !== this.oobBuffer[oobOff]) {
                    diffCount++;
                    oobDiffCount++;
                    if (this.oobMismatchSet.size < 512) this.oobMismatchSet.add(oobOff);
                    if (firstOobDiffAddr < 0) {
                      firstOobDiffAddr = oobOff;
                      firstOobChipVal = rawPages[srcOob];
                      firstOobBufVal = this.oobBuffer[oobOff];
                    }
                  }
                }
              }
            }
          }

          const done = isPhysical
            ? Math.min(total, (p + np) * stride)
            : Math.min(total, (p + np) * pageSize);
          this.updateProgressTelemetry(done, total, t0, np * stride, performance.now() - tc, '满速校验 NAND');
        }
      }

      const elapsedSec = Math.max(0.001, (performance.now() - t0) / 1000);
      const avgKib = (total / 1024) / elapsedSec;
      if (diffCount > 0) {
        const parts = [];
        if (mainDiffCount > 0) parts.push(`主区/物理区 ${mainDiffCount.toLocaleString()} 字节`);
        if (oobDiffCount > 0) parts.push(`OOB ${oobDiffCount.toLocaleString()} 字节`);
        if (firstDiffAddr >= 0) {
          this.gotoAddress(firstDiffAddr);
          this.log(`校验发现差异! 共 ${diffCount.toLocaleString()} 字节不一致 (${parts.join(' / ')}) | 首处差异地址: 0x${firstDiffAddr.toString(16).padStart(8,'0').toUpperCase()} (芯片=0x${firstChipVal.toString(16).padStart(2,'0')}, 缓冲区=0x${firstBufVal.toString(16).padStart(2,'0')})`);
        } else {
          this.switchWorkspaceTab('oob');
          this.gotoAddress(firstOobDiffAddr);
          this.log(`校验发现差异! 共 ${diffCount.toLocaleString()} 字节不一致 (${parts.join(' / ')}) | 首处 OOB 差异地址: 0x${firstOobDiffAddr.toString(16).padStart(8,'0').toUpperCase()} (芯片=0x${firstOobChipVal.toString(16).padStart(2,'0')}, 缓冲区=0x${firstOobBufVal.toString(16).padStart(2,'0')})`);
        }
      } else {
        this.log(`校验 100% 通过 (Verify OK)! 全部 ${total.toLocaleString()} 字节完全一致 | 耗时 ${elapsedSec.toFixed(2)} s (${avgKib.toFixed(1)} KiB/s)${this.ch341Diag()}`);
      }
    } catch (err) {
      this.log(`校验中止: ${err.message}${this.ch341Diag()}`);
    } finally {
      this.setBusy(false);
    }
  },

  async blankCheckChip() {
    if (!(await this.ensureConnected())) return;
    await this.readChip();
    for (let i = 0; i < this.mainBuffer.length; i++) {
      if (this.mainBuffer[i] !== 0xFF) {
        this.gotoAddress(i);
        this.log(`查空结果: 芯片非空! 首个非 0xFF 字节位于 0x${i.toString(16).padStart(8, '0').toUpperCase()} (值=0x${this.mainBuffer[i].toString(16).padStart(2, '0')})`);
        return;
      }
    }
    this.log(`查空通过 (Blank Check OK): 全部 ${this.mainBuffer.length.toLocaleString()} 字节均为 0xFF!`);
  },

  async runSpeedBenchmark() {
    if (!(await this.ensureConnected())) return;
    if (this.busy) return;
    this.setBusy(true, '正在运行 1MB URB 吞吐基准测试...');
    try {
      await this.applySpiConfig();
      const testLen = 1048576; // 1 MiB
      const chunk = 262144;    // 256 KiB per stream read

      const tRead0 = performance.now();
      for (let off = 0; off < testLen; off += chunk) {
        const tc = performance.now();
        await this.driver.streamRead([0x03, (off >>> 16) & 0xFF, (off >>> 8) & 0xFF, off & 0xFF], chunk);
        this.updateProgressTelemetry(off + chunk, testLen, tRead0, chunk, performance.now() - tc, '基准测试 读');
      }
      const readSec = (performance.now() - tRead0) / 1000;
      const readKib = (testLen / 1024) / readSec;

      const dummyWrite = new Uint8Array(65536);
      dummyWrite.fill(0xA5);
      const writeTestLen = 262144; // 256 KiB write test
      const tWrite0 = performance.now();
      for (let off = 0; off < writeTestLen; off += 65536) {
        const tc = performance.now();
        await this.driver.norProgramAccel(off, dummyWrite);
        this.updateProgressTelemetry(off + 65536, writeTestLen, tWrite0, 65536, performance.now() - tc, '基准测试 写');
      }
      const writeSec = (performance.now() - tWrite0) / 1000;
      const writeKib = (writeTestLen / 1024) / writeSec;

      this.log(`[URB 流水线基准测试报告] 连续读 (1MiB): ${readKib.toFixed(1)} KiB/s | 硬件加速写 (256KiB): ${writeKib.toFixed(1)} KiB/s`);
    } catch (err) {
      this.log(`基准测试异常: ${err.message}`);
    } finally {
      this.setBusy(false);
    }
  }
});
