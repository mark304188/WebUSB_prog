import { CH552_CONST, STATUS_NAMES } from './constants.js?v=20261211i';
// Hardware simulator (mock) is disabled; uncomment together with connectMock().
// import { HighSpeedMockCH552Device } from './mock-device.js?v=20261211i';

// High-speed pipelined CH552 WebUSB driver.
export class CH552HighSpeedDriver {
  constructor(snifferCallback) {
    this.device = null;
    this.isMock = false;
    this.snifferCb = snifferCallback;
    this.caps = 0;
    this.fwVersion = '0.0';
    this.uid = 'N/A';
  }

  logPacket(dir, ep, bytes, note = '', isBulkData = false) {
    if (!this.snifferCb) return;
    const mode = document.getElementById('selSnifferMode')?.value || 'cmd_only';
    if (mode === 'off') return;
    if (mode === 'cmd_only' && isBulkData) return;
    this.snifferCb(dir, ep, bytes, note);
  }

  async connectWebUSB() {
    if (!navigator.usb) {
      throw new Error('当前浏览器不支持 WebUSB API，请使用 Chrome / Edge，或切换至「满速硬件仿真器」。');
    }
    const dev = await navigator.usb.requestDevice({
      filters: [{ vendorId: CH552_CONST.VID, productId: CH552_CONST.PID }]
    });
    await dev.open();
    if (dev.configuration === null) {
      await dev.selectConfiguration(1);
    }
    await dev.claimInterface(0);
    this.device = dev;
    this.isMock = false;
  }

  async connectMock() {
    this.device = new HighSpeedMockCH552Device();
    this.isMock = true;
  }

  async disconnect() {
    if (this.device && !this.isMock) {
      try { await this.device.close(); } catch (e) {}
    }
    this.device = null;
  }

  // Send a compact command frame [cmd, len, ...payload] (<= 64 bytes)
  async sendCmdFrame(cmd, payload = [], note = '') {
    if (!this.device) throw new Error('设备未连接');
    const frame = new Uint8Array(2 + payload.length);
    frame[0] = cmd;
    frame[1] = payload.length;
    frame.set(payload, 2);
    this.logPacket('OUT', 'EP3(0x03)', frame, note, false);
    await this.device.transferOut(CH552_CONST.EP_OUT, frame);
    this.lastCmdEndMs = performance.now();
  }

  /**
   * HIGH-SPEED PIPELINED READ ENGINE:
   * Instead of looping 64 bytes at a time in JS, we enqueue multiple 64KiB (65536B)
   * OS-level URB requests concurrently via Promise.all, plus the trailing 1-byte status!
   * Because 65536 is an exact multiple of wMaxPacketSize (64), the USB host controller
   * packs 1024 back-to-back 64B packets per URB with zero 1ms frame gaps.
   */
  async readPipelinedStream(totalDataBytes, readTrailingStatus = true, note = '') {
    if (!this.device) throw new Error('设备未连接');

    const urbSize = 65536; // 64 KiB per URB (exact multiple of 64B max packet size)
    const out = new Uint8Array(totalDataBytes);
    let offset = 0;

    // Build list of URB chunk sizes for the data phase
    const chunkLengths = [];
    let rem = totalDataBytes;
    while (rem > 0) {
      const take = Math.min(urbSize, rem);
      chunkLengths.push(take);
      rem -= take;
    }

    // Concurrently submit all data URBs (+ trailing 1-byte status URB if totalDataBytes % 64 === 0)
    const canPipelineStatus = readTrailingStatus && (totalDataBytes % 64 === 0);
    const promises = chunkLengths.map(len => this.device.transferIn(CH552_CONST.EP_IN, len));
    if (canPipelineStatus) {
      promises.push(this.device.transferIn(CH552_CONST.EP_IN, 1));
    }

    const results = await Promise.all(promises);

    const dataResultCount = chunkLengths.length;
    for (let i = 0; i < dataResultCount; i++) {
      const res = results[i];
      const view = new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
      const copyLen = Math.min(view.length, totalDataBytes - offset);
      out.set(view.subarray(0, copyLen), offset);
      offset += copyLen;

      // Handle rare case where trailing status byte got merged into a short final packet
      if (readTrailingStatus && !canPipelineStatus && i === dataResultCount - 1 && view.length === copyLen + 1) {
        const st = view[copyLen];
        this.logPacket('IN', 'EP2(0x82)', out.subarray(0, Math.min(32, out.length)), `${note} [URB Pipelined ${totalDataBytes}B, st=0x${st.toString(16)}]`, true);
        return { data: out, status: st };
      }
    }

    // If any bytes remain (e.g. partial URB return), top up in a single call
    while (offset < totalDataBytes) {
      const res = await this.device.transferIn(CH552_CONST.EP_IN, totalDataBytes - offset);
      const view = new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
      out.set(view.subarray(0, Math.min(view.length, totalDataBytes - offset)), offset);
      offset += view.length;
    }

    let status = 0;
    if (readTrailingStatus) {
      if (canPipelineStatus) {
        const stRes = results[results.length - 1];
        const stView = new Uint8Array(stRes.data.buffer, stRes.data.byteOffset, stRes.data.byteLength);
        status = stView[0] ?? 0;
      } else {
        const stRes = await this.device.transferIn(CH552_CONST.EP_IN, 1);
        const stView = new Uint8Array(stRes.data.buffer, stRes.data.byteOffset, stRes.data.byteLength);
        status = stView[0] ?? 0;
      }
    }

    this.logPacket('IN', 'EP2(0x82)', out.subarray(0, Math.min(32, out.length)), `${note} [URB Pipelined ${totalDataBytes}B, URBs=${promises.length}]`, true);
    return { data: out, status };
  }

  // Read small fixed reply (1 ~ 64 bytes)
  async readSmallReply(byteLength, note = '') {
    if (!this.device) throw new Error('设备未连接');
    const res = await this.device.transferIn(CH552_CONST.EP_IN, Math.max(byteLength, 64));
    const view = new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
    const out = view.subarray(0, byteLength);
    this.logPacket('IN', 'EP2(0x82)', out, note, false);
    return out;
  }

  /**
   * HIGH-SPEED PIPELINED WRITE ENGINE:
   * Passes the entire large data chunk (e.g. 32KiB / 64KiB / 132KiB) directly to
   * OS kernel WinUSB/libusb via `device.transferOut` without JS 64-byte slicing!
   */
  async sendLargeBulkOut(dataBytes, note = '', chunkSize = 65536) {
    if (!this.device) throw new Error('设备未连接');
    const maxOsUrb = Math.max(64, Math.min(65536, chunkSize));
    const stats = {
      size: dataBytes.length,
      chunks: 0,
      // Time the bridge was left without a pending OUT packet.  It only waits
      // ~130 ms (65536 spins of usb_service) before giving up with ST_TIMEOUT,
      // so a slow JS/Chrome gap between the command frame and the data is
      // fatal.
      headerGapMs: Math.max(0, performance.now() - (this.lastCmdEndMs || 0)),
      maxGapMs: 0,
      totalMs: 0
    };
    const t0 = performance.now();
    let last = t0;
    const send = async (slice) => {
      await this.device.transferOut(CH552_CONST.EP_OUT, slice);
      const now = performance.now();
      stats.chunks++;
      stats.maxGapMs = Math.max(stats.maxGapMs, now - last);
      last = now;
    };
    if (dataBytes.length <= maxOsUrb) {
      await send(dataBytes);
    } else if (maxOsUrb < 65536) {
      // Sequenced chunks with a URB boundary between them. The reference host
      // tools (pyusb / ufprog) use 16-32 KiB chunks for the accelerated
      // program burst; one huge 64 KiB URB keeps the CH552 OUT double buffer
      // saturated and has been seen to desynchronise the frame stream.
      for (let off = 0; off < dataBytes.length; off += maxOsUrb) {
        await send(dataBytes.subarray(off, Math.min(off + maxOsUrb, dataBytes.length)));
      }
    } else {
      // Enqueue multiple 64 KiB OUT URBs concurrently so OS kernel streams them back-to-back
      const promises = [];
      for (let off = 0; off < dataBytes.length; off += maxOsUrb) {
        const slice = dataBytes.subarray(off, Math.min(off + maxOsUrb, dataBytes.length));
        promises.push(this.device.transferOut(CH552_CONST.EP_OUT, slice));
      }
      await Promise.all(promises);
      stats.chunks = promises.length;
      stats.maxGapMs = performance.now() - t0;
    }
    stats.totalMs = performance.now() - t0;
    this.lastBulkStats = stats;
    this.logPacket('OUT', 'EP3(0x03)', dataBytes.subarray(0, Math.min(32, dataBytes.length)), `${note} [OS Burst ${dataBytes.length}B]`, true);
  }

  // 2.3 EP0 Vendor Status & UID Query (bRequest = 0x42)
  async queryEp0Status() {
    if (!this.device) throw new Error('设备未连接');
    const res = await this.device.controlTransferIn({
      requestType: 'vendor',
      recipient: 'device',
      request: CH552_CONST.EP0_DIAG_REQ,
      value: 0,
      index: 0
    }, 64);
    const raw = new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
    this.logPacket('IN', 'EP0(0x42)', raw, 'EP0_VENDOR_DIAG', false);
    const sig = String.fromCharCode(raw[0], raw[1], raw[2]);
    let uidHex = 'N/A';
    if (raw.length >= 60) {
      uidHex = Array.from(raw.subarray(55, 60)).map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    }
    this.uid = uidHex;
    return {
      raw,
      sig,
      protoVer: raw[3],
      fwMajor: raw[4],
      fwMinor: raw[5],
      uep23Mod: raw[6],
      uep2Ctrl: raw[7],
      uep3Ctrl: raw[8],
      tick: raw[21] | (raw[22] << 8),
      irqCount: raw[23],
      ep3Count: raw[24],
      ep2Count: raw[25],
      ep0SetupCount: raw[26],
      lastCmd: raw[27],
      stage: raw[28],
      uid: uidHex
    };
  }

  /**
   * Compact EP0 diagnostic sample.  The vendor request is answered by the
   * USB interrupt, so it still works while the main loop is spinning inside
   * a stalled flash command - which is exactly when the bulk endpoints stop
   * telling us anything.
   */
  async readDiagSample() {
    if (!this.device) return null;
    const res = await this.device.controlTransferIn({
      requestType: 'vendor',
      recipient: 'device',
      request: CH552_CONST.EP0_DIAG_REQ,
      value: 0,
      index: 0
    }, 64);
    const raw = new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
    if (raw.length < 29 || String.fromCharCode(raw[0], raw[1], raw[2]) !== 'CSP') return null;
    return {
      lastCmd: raw[27],
      stage: raw[28],
      frameLen: raw[16],
      frameReady: raw[10],
      hadFrame: raw[15],
      replyLen: raw[17],
      replyOff: raw[18],
      inPreLen: raw[19],
      rxLen: raw[20],
      outCount: raw[24],
      inCount: raw[25],
      setupCount: raw[26],
      ep3Ctrl: raw[8],
      tick: raw[21] | (raw[22] << 8)
    };
  }

  /**
   * Re-synchronise the bulk pipes after a command aborted in the middle of
   * its data phase.
   *
   * The bridge keeps consuming whatever OUT packets are still in flight and
   * parses each of them as a new command, so the replies that follow belong
   * to garbage frames; the real reply is overwritten by them.  Everything
   * sent afterwards reports ST_LEN until the pipes are reset, therefore the
   * only way back is the firmware's own usb_bulk_reset(): SET_INTERFACE
   * (selectAlternateInterface) triggers it and also drops any pending
   * transfer in the host stack.  clearHalt() is the fallback for hosts that
   * only reset the local pipe.
   */
  async resyncLink() {
    if (!this.device) throw new Error('设备未连接');
    let reset = false;
    try {
      // SET_INTERFACE: the firmware answers it with usb_bulk_reset(), which
      // drops the half-sent reply, the queued OUT frame and restarts both
      // toggles in the same step as the host stack.
      await this.device.selectAlternateInterface(0, 0);
      reset = true;
    } catch (e) { /* not claimed / host refused: fall back below */ }
    if (!reset) {
      // clearHalt() only resets the local pipe on some hosts, so a stale IN
      // buffered reply may still be pending; the PING loop below skips it.
      for (const dir of ['out', 'in']) {
        try { await this.device.clearHalt(dir); } catch (e) { /* best effort */ }
      }
    }
    // A mis-parsed frame may have latched the software chip select.
    await this.sendCmdFrame(CH552_CONST.CMD_CS, [1], 'CMD_CS(1) RESYNC');
    let lastErr = null;
    for (let i = 0; i < 3; i++) {
      try { return await this.ping(); } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('链路重新同步失败');
  }

  async ping() {
    await this.sendCmdFrame(CH552_CONST.CMD_PING, [], 'CMD_PING');
    const r = await this.readSmallReply(5, 'PING_REPLY');
    const sig = String.fromCharCode(r[1], r[2], r[3]);
    if (r[0] !== 0 || sig !== 'CSP') {
      throw new Error(`PING 校验异常: status=${r[0]}, sig=${sig}`);
    }
    return r[4];
  }

  async getInfo() {
    await this.sendCmdFrame(CH552_CONST.CMD_GET_INFO, [], 'CMD_GET_INFO');
    const r = await this.readSmallReply(10, 'INFO_REPLY');
    this.fwVersion = `${r[5]}.${r[6]}`;
    return {
      status: r[0],
      vid: r[1] | (r[2] << 8),
      pid: r[3] | (r[4] << 8),
      fwVersion: this.fwVersion,
      spiMode: r[7],
      spiDiv: r[8]
    };
  }

  async getCaps() {
    await this.sendCmdFrame(CH552_CONST.CMD_GET_CAPS, [], 'CMD_GET_CAPS');
    const r = await this.readSmallReply(16, 'CAPS_REPLY');
    this.caps = r[1] | (r[2] << 8);
    return {
      status: r[0],
      caps: this.caps,
      maxFrame: r[3],
      maxPrefix: r[4],
      protoVer: r[5]
    };
  }

  async setSpiCfg(div, mode3) {
    await this.sendCmdFrame(CH552_CONST.CMD_SET_SPI_CFG, [div, mode3 ? 1 : 0], `CMD_SET_SPI_CFG(div=${div}, mode=${mode3?3:0})`);
    const r = await this.readSmallReply(1, 'SET_SPI_CFG_REPLY');
    if (r[0] !== 0) throw new Error(`SET_SPI_CFG 失败: ${STATUS_NAMES[r[0]]}`);
  }

  // NO REPLY COMMANDS (Never call transferIn!)
  async setCs(level) {
    await this.sendCmdFrame(CH552_CONST.CMD_CS, [level ? 1 : 0], `CMD_CS(${level})`);
  }

  async spiWriteNoReply(bytes) {
    await this.sendCmdFrame(CH552_CONST.CMD_SPI_WRITE, Array.from(bytes), 'CMD_SPI_WRITE');
  }

  async spiXfer(txBytes) {
    await this.sendCmdFrame(CH552_CONST.CMD_SPI_XFER, Array.from(txBytes), 'CMD_SPI_XFER');
    const r = await this.readSmallReply(txBytes.length + 1, 'SPI_XFER_REPLY');
    if (r[0] !== 0) throw new Error(`SPI_XFER 失败: ${STATUS_NAMES[r[0]]}`);
    return r.subarray(1);
  }

  async gpioWrite(pin, val) {
    await this.sendCmdFrame(CH552_CONST.CMD_GPIO_WRITE, [pin, val ? 1 : 0], `CMD_GPIO_WRITE(${pin},${val})`);
    const r = await this.readSmallReply(1, 'GPIO_WRITE_REPLY');
    return r[0];
  }

  async gpioRead(pin) {
    await this.sendCmdFrame(CH552_CONST.CMD_GPIO_READ, [pin], `CMD_GPIO_READ(${pin})`);
    const r = await this.readSmallReply(2, 'GPIO_READ_REPLY');
    return r[1];
  }

  // 4.10 Stream Write (0x20) with OS-level burst
  async streamWrite(prefixBytes, dataBytes, opts = {}) {
    // Program/erase commands clear the write-enable latch, so the caller can
    // ask for WREN to be re-sent as part of the same stream command.
    if (opts.wren) await this.streamWrite([0x06], null);
    const count = dataBytes ? dataBytes.length : 0;
    const preLen = prefixBytes ? prefixBytes.length : 0;
    const payload = [
      count & 0xFF, (count >> 8) & 0xFF, (count >> 16) & 0xFF,
      preLen, ...(prefixBytes || [])
    ];
    await this.sendCmdFrame(CH552_CONST.CMD_STREAM_WRITE, payload, `CMD_STREAM_WRITE(cnt=${count})`);
    if (count > 0) {
      await this.sendLargeBulkOut(dataBytes, 'STREAM_WRITE_DATA');
    }
    const r = await this.readSmallReply(1, 'STREAM_WRITE_STATUS');
    if (r[0] !== 0) throw new Error(`CMD_STREAM_WRITE 失败: ${STATUS_NAMES[r[0]]}`);
  }

  // 4.10 Stream Read (0x21) with concurrent URB pre-queueing
  async streamRead(prefixBytes, count) {
    const preLen = prefixBytes ? prefixBytes.length : 0;
    const payload = [
      count & 0xFF, (count >> 8) & 0xFF, (count >> 16) & 0xFF,
      preLen, ...(prefixBytes || [])
    ];
    await this.sendCmdFrame(CH552_CONST.CMD_STREAM_READ, payload, `CMD_STREAM_READ(cnt=${count})`);
    const { data, status } = await this.readPipelinedStream(count, true, 'STREAM_READ');
    if (status !== 0) throw new Error(`CMD_STREAM_READ 状态错误: ${STATUS_NAMES[status]}`);
    return data;
  }

  // 4.13 Hardware Accelerated NOR Erase (0x24) -> 4B [status, done24_le]
  async norEraseAccel(addr, len) {
    const payload = [
      addr & 0xFF, (addr >> 8) & 0xFF, (addr >> 16) & 0xFF,
      len & 0xFF, (len >> 8) & 0xFF, (len >> 16) & 0xFF
    ];
    await this.sendCmdFrame(CH552_CONST.CMD_NOR_ERASE, payload, `CMD_NOR_ERASE(0x${addr.toString(16)}, ${len}B)`);
    const r = await this.readSmallReply(4, 'NOR_ERASE_REPLY');
    const done = r[1] | (r[2] << 8) | (r[3] << 16);
    if (r[0] !== 0) throw new Error(`NOR 加速擦除失败 (完成 ${done} 扇区): ${STATUS_NAMES[r[0]]}`);
    const expect = Math.floor(len / 4096);
    if (done !== expect) throw new Error(`NOR 加速擦除扇区数不符 (${done}/${expect})`);
    return done;
  }

  // 4.13 Hardware Accelerated NOR Program (0x23) -> 4B [status, done24_le]
  /**
   * Command frame + data phase in one continuous transfer.
   *
   * The frame is padded to a full 64-byte packet so the data starts on a
   * packet boundary (a short frame would swallow the first 56 data bytes),
   * and padding is ignored by the dispatcher because the header carries the
   * real payload length.  Sending both in the same transfer leaves no JS/IPC
   * gap at all: the bridge gives a streaming command up as ST_TIMEOUT after
   * ~130 ms without an OUT packet, which a split frame/data pair can hit on a
   * busy host.
   */
  async sendCmdFrameWithData(cmd, payload, dataBytes, chunkSize = 16384) {
    if (!this.device) throw new Error('设备未连接');
    const frame = new Uint8Array(64);
    frame[0] = cmd;
    frame[1] = payload.length;
    frame.set(payload, 2);
    this.logPacket('OUT', 'EP3(0x03)', frame.subarray(0, 2 + payload.length), `CMD(0x${cmd.toString(16)})+DATA [merged]`, false);

    const total = dataBytes.length;
    const first = Math.min(chunkSize, total);
    const head = new Uint8Array(64 + first);
    head.set(frame, 0);
    head.set(dataBytes.subarray(0, first), 64);
    const t0 = performance.now();
    let off = first;
    const stats = { size: total, chunks: 0, headerGapMs: 0, maxGapMs: 0, totalMs: 0 };
    let last = t0;
    const send = async (bytes) => {
      await this.device.transferOut(CH552_CONST.EP_OUT, bytes);
      const now = performance.now();
      stats.chunks++;
      stats.maxGapMs = Math.max(stats.maxGapMs, now - last);
      last = now;
    };
    await send(head);
    const step = Math.min(chunkSize, 65536);
    while (off < total) {
      const end = Math.min(off + step, total);
      await send(dataBytes.subarray(off, end));
      off = end;
    }
    stats.totalMs = performance.now() - t0;
    this.lastBulkStats = stats;
    this.logPacket('OUT', 'EP3(0x03)', dataBytes.subarray(0, Math.min(32, total)), `[merged ${total}B]`, true);
  }

  async norProgramAccel(addr, dataBytes) {
    const len = dataBytes.length;
    const payload = [
      addr & 0xFF, (addr >> 8) & 0xFF, (addr >> 16) & 0xFF,
      len & 0xFF, (len >> 8) & 0xFF, (len >> 16) & 0xFF
    ];
    // Arm the IN read before feeding the burst.  The bridge queues the reply
    // as soon as the command finishes; if it aborted early, the packets still
    // in flight get parsed as new commands and their 1-byte replies replace
    // the pending 4-byte one (reply_begin() -> usb_in_arm() drops it), so
    // reading afterwards only ever reports a garbage status.
    const reply = this.readSmallReply(4, 'NOR_PROGRAM_REPLY');
    reply.catch(() => { /* awaited below */ });
    try {
      // Frame and data in one transfer: 16 KiB data chunks, like
      // host/speedtest.py's fw engine, but with no host-side gap.
      await this.sendCmdFrameWithData(CH552_CONST.CMD_NOR_PROGRAM, payload, dataBytes, 16384);
    } catch (err) {
      await reply.catch(() => { /* keep the IN stream aligned */ });
      throw err;
    }
    const r = await reply;
    const done = r[1] | (r[2] << 8) | (r[3] << 16);
    // Keep the burst statistics with the error: the caller logs them, and by
    // then a later bulk transfer (the fallback's page writes) would have
    // overwritten them.
    const fail = (msg) => {
      const e = new Error(msg);
      e.bulkStats = this.lastBulkStats;
      return e;
    };
    if (r[0] !== 0) throw fail(`NOR 加速写入失败 (完成 ${done}B): ${STATUS_NAMES[r[0]]}`);
    if (done !== len) throw fail(`NOR 加速写入完成字节数不符 (${done}/${len})`);
    return done;
  }

  // 4.13 Hardware Accelerated NAND Config (0x25)
  async nandSetCfg(page, oob, flags) {
    const payload = [page & 0xFF, (page >> 8) & 0xFF, oob & 0xFF, (oob >> 8) & 0xFF, flags & 0xFF];
    await this.sendCmdFrame(CH552_CONST.CMD_NAND_SET_CFG, payload, `CMD_NAND_SET_CFG(${page}+${oob}, flags=${flags})`);
    const r = await this.readSmallReply(1, 'NAND_CFG_REPLY');
    if (r[0] !== 0) throw new Error(`NAND_SET_CFG 失败: ${STATUS_NAMES[r[0]]}`);
  }

  // 4.13 Hardware Accelerated NAND Read Pages (0x26) with Pipelined URBs
  async nandReadPagesAccel(pageAddr, npages, stride) {
    const payload = [
      pageAddr & 0xFF, (pageAddr >> 8) & 0xFF, (pageAddr >> 16) & 0xFF,
      npages & 0xFF, (npages >> 8) & 0xFF
    ];
    const totalBytes = npages * stride;
    await this.sendCmdFrame(CH552_CONST.CMD_NAND_READ_PAGES, payload, `CMD_NAND_READ_PAGES(p=${pageAddr}, n=${npages}, ${totalBytes}B)`);
    const { data, status } = await this.readPipelinedStream(totalBytes, true, 'NAND_READ_PAGES');
    if (status !== 0) throw new Error(`NAND 读页失败 (page=${pageAddr}): ${STATUS_NAMES[status]}`);
    return data;
  }

  // 4.13 Hardware Accelerated NAND Program Pages (0x27) with OS Burst
  async nandProgramPagesAccel(pageAddr, npages, rawPageData) {
    const payload = [
      pageAddr & 0xFF, (pageAddr >> 8) & 0xFF, (pageAddr >> 16) & 0xFF,
      npages & 0xFF, (npages >> 8) & 0xFF
    ];
    await this.sendCmdFrame(CH552_CONST.CMD_NAND_PROGRAM_PAGES, payload, `CMD_NAND_PROGRAM_PAGES(p=${pageAddr}, n=${npages})`);
    await this.sendLargeBulkOut(rawPageData, 'NAND_PROGRAM_BURST');
    const r = await this.readSmallReply(4, 'NAND_PROGRAM_REPLY');
    const done = r[1] | (r[2] << 8) | (r[3] << 16);
    if (r[0] !== 0) throw new Error(`NAND 页编程失败 (已完成 ${done} 页): ${STATUS_NAMES[r[0]]}`);
    return done;
  }

  // 4.14 I2C 24Cxx Commands (0x50..0x53)
  // CMD_I2C_PROBE (0x50) / 总线扫描已移除：24Cxx 型号由用户手动选择。

  async i2cSetCfg(dev7, addrBytes, page, blkBits) {
    const payload = [dev7 & 0xFF, addrBytes & 0xFF, page & 0xFF, blkBits & 0xFF];
    await this.sendCmdFrame(CH552_CONST.CMD_I2C_CFG, payload, `CMD_I2C_CFG(0x${dev7.toString(16)}, ${addrBytes}B, p=${page}, blk=${blkBits})`);
    const r = await this.readSmallReply(1, 'I2C_CFG_REPLY');
    if (r[0] !== 0) throw new Error(`I2C_CFG 失败: ${STATUS_NAMES[r[0]]}`);
  }

  async i2cRead(addr, len) {
    const payload = [
      addr & 0xFF, (addr >> 8) & 0xFF, (addr >> 16) & 0xFF, (addr >> 24) & 0xFF,
      len & 0xFF, (len >> 8) & 0xFF, (len >> 16) & 0xFF, (len >> 24) & 0xFF
    ];
    await this.sendCmdFrame(CH552_CONST.CMD_I2C_READ, payload, `CMD_I2C_READ(0x${addr.toString(16)}, ${len}B)`);
    const { data, status } = await this.readPipelinedStream(len, true, 'I2C_READ');
    if (status !== 0) throw new Error(`I2C 读取 NACK: ${STATUS_NAMES[status]}`);
    return data;
  }

  async i2cWrite(addr, dataBytes) {
    const len = dataBytes.length;
    const payload = [
      addr & 0xFF, (addr >> 8) & 0xFF, (addr >> 16) & 0xFF, (addr >> 24) & 0xFF,
      len & 0xFF, (len >> 8) & 0xFF, (len >> 16) & 0xFF, (len >> 24) & 0xFF
    ];
    await this.sendCmdFrame(CH552_CONST.CMD_I2C_WRITE, payload, `CMD_I2C_WRITE(0x${addr.toString(16)}, ${len}B)`);
    await this.sendLargeBulkOut(dataBytes, 'I2C_WRITE_BURST');
    const r = await this.readSmallReply(4, 'I2C_WRITE_REPLY');
    const done = r[1] | (r[2] << 8) | (r[3] << 16);
    if (r[0] !== 0) throw new Error(`I2C 写入中止 (已完成 ${done}B): ${STATUS_NAMES[r[0]]}`);
    return done;
  }
}
