import { CH552_CONST, STATUS_NAMES } from './constants.js?v=20261213e';
// Hardware simulator (mock) is disabled; uncomment together with connectMock().
// import { HighSpeedMockCH552Device } from './mock-device.js?v=20261213e';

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
  /**
   * Write SPI NOR status register 1 (SR1).  Used to clear a stuck WEL before
   * the accelerator, which reads WEL=1 as "the previous page is still being
   * programmed"; a part that raises WIP unreliably after a WP# glitch on the
   * board needs this.
   */
  async norWriteSr1(value) {
    await this.streamWrite([0x06], null);          // WREN
    await this.sendCmdFrame(CH552_CONST.CMD_CS, [0], 'CMD_CS(0) WRSR');
    await this.spiWriteNoReply([0x01, value]);     // WRSR1
    await this.sendCmdFrame(CH552_CONST.CMD_CS, [1], 'CMD_CS(1) WRSR');
    await this.sendCmdFrame(CH552_CONST.CMD_CS, [1], 'CMD_CS(1) WRSR-done');
  }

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
  async sendLargeBulkOut(dataBytes, note = '', chunkSize = 65536, onChunk = null) {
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
      if (onChunk) onChunk(Math.min(dataBytes.length, stats.chunks * Math.min(Math.max(64, Math.min(65536, chunkSize)), dataBytes.length)));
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
      inArmed: (raw[12] >> 1) & 1,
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
   * Wait until the bridge has consumed the whole OUT queue and has no reply
   * left for us, swallowing replies that are still armed.
   *
   * A burst that aborts early leaves the rest of its data in the pipe; the
   * bridge parses those packets as commands (some of them really do program
   * or erase) and queues one reply per bogus command.  Reading the next reply
   * blind therefore returns a leftover, so wait here first.  The EP0 vendor
   * status is answered from the USB interrupt and stays readable throughout.
   */
  /**
   * Abort any bulk transfer that is still in flight (used before draining a
   * failed burst).  clearHalt() only: selectAlternateInterface() must NOT be
   * used, because issuing SET_INTERFACE for the setting that is already
   * selected makes Chrome drop the interface selection and every following
   * transfer fails with "not part of a claimed and selected alternate
   * interface".
   */
  async abortPendingBulk() {
    let ok = false;
    for (const dir of ['out', 'in']) {
      try {
        await this.device.clearHalt(dir);
        ok = true;
      } catch (e) { /* best effort */ }
    }
    return ok;
  }

  async drainLink(timeoutMs = 8000) {
    if (!this.device) return false;
    const t0 = performance.now();
    let lastOut = -1;
    let stable = 0;
    let armed = 0;
    for (;;) {
      let s = null;
      try { s = await this.readDiagSample(); } catch (e) { return false; }
      if (!s) return false;
      stable = s.outCount === lastOut ? stable + 1 : 0;
      lastOut = s.outCount;
      const outIdle = s.stage === 0 && s.frameReady === 0;

      // A reply still armed for the host: take it and throw it away.  Some
      // hosts do not forward CLEAR_FEATURE to the bridge, so the armed bit can
      // stay set; bail out after a few tries instead of spinning on it.
      if (s.inArmed) {
        if (++armed > 3) return false;
        try { await this.device.transferIn(CH552_CONST.EP_IN, 64); } catch (e) { /* ignore */ }
        continue;
      }
      armed = 0;
      if (outIdle && !s.hadFrame && s.inPreLen === 0 && s.replyOff >= s.replyLen && stable >= 1) {
        return true;
      }
      if (performance.now() - t0 > timeoutMs) return false;
      await new Promise(r => setTimeout(r, 30));
    }
  }

  /**
   * Re-synchronise the bulk pipes after a command aborted in the middle of
   * its data phase.
   *
   * The bridge keeps consuming whatever OUT packets are still in flight and
   * parses each of them as a new command, so the replies that follow belong
   * to garbage frames; the real reply is overwritten by them.  Cancelling the
   * pending transfer (clearHalt) plus one expendable frame and a PING retry
   * puts both sides back in phase without touching the interface selection.
   */
  async resyncLink() {
    if (!this.device) throw new Error('设备未连接');
    await this.abortPendingBulk();
    // Let the bridge chew through the aborted burst and drop its replies
    // before anything new is sent.
    await this.drainLink();
    // A reset pipe may lose the next packet to a toggle mismatch and a
    // mis-parsed frame may have latched the software chip select, so the
    // first frame here is expendable.
    await this.sendCmdFrame(CH552_CONST.CMD_CS, [1], 'CMD_CS(1) RESYNC').catch(() => {});
    let lastErr = null;
    for (let i = 0; i < 3; i++) {
      try { return await this.ping(); } catch (e) { lastErr = e; }
    }
    // Host-side selection lost (should not happen without SET_INTERFACE, but
    // a competing driver or a reset can do it): claim again and retry.
    try {
      await this.device.claimInterface(0);
      for (let i = 0; i < 2; i++) {
        try { return await this.ping(); } catch (e) { lastErr = e; }
      }
    } catch (e) { /* fall through to the error below */ }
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
  async norProgramAccel(addr, dataBytes, onProgress = null, opts = {}) {
    const len = dataBytes.length;
    const payload = [
      addr & 0xFF, (addr >> 8) & 0xFF, (addr >> 16) & 0xFF,
      len & 0xFF, (len >> 8) & 0xFF, (len >> 16) & 0xFF
    ];
    const step = Math.max(64, Math.min(65536, opts.chunkSize || 4096));
    const depth = Math.max(1, Math.min(64, opts.depth || 8));
    const trace = typeof opts.trace === 'function' ? opts.trace : null;
    const t0 = performance.now();
    const t = (m) => { if (trace) trace(`${m} (+${(performance.now() - t0).toFixed(1)} ms)`); };

    // Send the command frame and confirm the bridge really dispatched it.  A
    // frame lost to a toggle mismatch would make the following data packets be
    // parsed as commands (ST_LEN churn), so re-send it instead of feeding data
    // nobody asked for.  The vendor status is answered from the USB ISR and
    // also reports UEP3_CTRL (the OUT toggle), which is what a mismatch shows.
    const sendFrame = (tag = '') => this.sendCmdFrame(CH552_CONST.CMD_NOR_PROGRAM, payload,
      `CMD_NOR_PROGRAM(0x${addr.toString(16)}, ${len}B)${tag}`);
    await sendFrame();

    // While tracing, confirm the frame was really dispatched (answers "was the
    // header packet dropped?").  It costs an EP0 round trip, so it stays out of
    // the normal path: every refusal so far came back as a page-level ST_ERR
    // with a real `done` count, never as a lost frame.
    if (trace) {
      let ok = false;
      let lastSeen = -1;
      let ep3 = -1;
      for (let attempt = 0; !ok && attempt < 3; attempt++) {
        for (let i = 0; i < 6; i++) {
          let s0 = null;
          try { s0 = await this.readDiagSample(); } catch (e) { /* EP0 busy */ }
          if (s0) {
            lastSeen = s0.lastCmd;
            ep3 = s0.ep3Ctrl;
            if (s0.lastCmd === CH552_CONST.CMD_NOR_PROGRAM) { ok = true; break; }
          }
          await new Promise(r => setTimeout(r, 2));
        }
        if (!ok && attempt < 2) await sendFrame(` RETRY ${attempt + 1}`);
      }
      if (!ok) {
        const e = new Error(`命令帧未被固件受理 (lastCmd=0x${(lastSeen & 0xFF).toString(16)}, UEP3_CTRL=0x${(ep3 & 0xFF).toString(16)})`);
        e.done = 0;
        e.reply = '';
        throw e;
      }
      t(`命令帧已确认, 数据 ${len} B / ${step} B 分块 / 在途 ${depth}`);
    }

    // opts.earlyReply: arm the IN read before the data so a reply that arrives
    // while the burst is still queued is captured before any mis-parsed data
    // packet can replace it (reply_begin() -> usb_in_arm() drops the old one).
    const early = opts.earlyReply ? this.readSmallReply(4, 'NOR_PROGRAM_REPLY') : null;
    if (early) early.catch(() => { /* awaited below */ });

    // Feed the data phase with several transfers in flight, and stop as soon
    // as the bridge has queued a reply (the command ended early): the OUT
    // queue is otherwise eaten by mis-parsed commands at a few KiB/s.
    const pending = [];
    let stoppedAt = 0;
    let lastCheck = 0;
    const checkEvery = step * 4;
    for (let off = 0; off < len; off += step) {
      if (off - lastCheck >= checkEvery) {
        lastCheck = off;
        let s = null;
        try { s = await this.readDiagSample(); } catch (e) { /* EP0 busy */ }
        if (s && (s.inArmed === 1 || s.inPreLen > 0)) {
          stoppedAt = off;
          t(`bridge 已排好回复, 在第 ${off} 字节处停止发送 (stage=${s.stage}, frameReady=${s.frameReady})`);
          break;
        }
      }
      const end = Math.min(off + step, len);
      const p = this.device.transferOut(CH552_CONST.EP_OUT, dataBytes.subarray(off, end))
        .then(() => { if (onProgress) onProgress(end); });
      pending.push(p);
      if (trace && off / step < 4) t(`开始块 ${end / step}`);
      if (pending.length >= depth) {
        const idx = (off + step) / step;
        // Race the data phase against the reply: a command that aborted early
        // answers while its data is still queued, and waiting for that queue to
        // be eaten by mis-parsed commands is what cost 1-2 s per refusal.
        if (early) {
          const winner = await Promise.race([
            pending[0].then(() => 'data').catch(() => 'data'),
            early.then(() => 'reply').catch(() => 'reply')
          ]);
          if (winner === 'reply') {
            await this.abortPendingBulk();
            stoppedAt = end;
            t(`bridge 已回复, 取消剩下的 ${len - end} B 数据`);
            break;
          }
          pending.shift();
        } else {
          await pending.shift();
        }
        if (trace && idx <= 4) t(`块 ${idx} 完成`);
      }
    }
    let dataDone = false;
    const dataAll = Promise.all(pending)
      .then(() => { dataDone = true; })
      .catch(() => {});
    if (trace) t('数据阶段结束' + (stoppedAt ? ` (提前停止于 ${stoppedAt} B)` : ''));

    // If the reply is already there while data is still queued, the command
    // ended early: cancel the rest so the bridge does not parse those packets
    // as commands (that churn is what cost seconds per failed burst).
    let r;
    if (early) {
      r = await early;
      if (!dataDone) {
        await this.abortPendingBulk();
        if (trace) t('命令提前结束, 已取消剩余数据');
        // Deliberately do NOT wait for the cancelled transfer: on Windows the
        // URB only settles when the driver times it out, which is what made a
        // refused page cost 1.2 s instead of a few ms.
      } else {
        await dataAll;
      }
    } else {
      await dataAll;
      r = await this.readSmallReply(4, 'NOR_PROGRAM_REPLY');
    }
    const done = r[1] | (r[2] << 8) | (r[3] << 16);
    const reply = Array.from(r, b => b.toString(16).padStart(2, '0')).join(' ');
    if (trace) t(`回复 [${reply}] status=${r[0]} done=${done}`);

    const fail = (msg) => {
      const e = new Error(msg);
      e.done = done;
      e.reply = reply;
      e.stoppedAt = stoppedAt;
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
