import { CH552_CONST } from './constants.js?v=20261213e';

/**
 * CH341A USB-SPI bridge driver.
 *
 * The transfer format follows flashrom's programmers/ch341a_spi.c:
 *   - bulk OUT endpoint 2, bulk IN endpoint 2 (0x02 / 0x82)
 *   - every CH341 stream packet is 32 bytes: 1 command byte + up to 31 data bytes
 *   - SPI data is sent/received LSB-first, so every byte is bit-reversed
 *   - CS is toggled with UIO stream packets around each SPI command
 *
 * Only SPI is implemented here. I2C / GPIO from the CH552 toolchain are not
 * available in this mode.
 */

const CH341 = {
  VID: 0x1A86,
  PID: 0x5512,
  EP_NUM: 2, // bulk OUT 0x02 / bulk IN 0x82
  PACKET_LEN: 0x20,
  SPI_STREAM: 0xA8,
  I2C_STREAM: 0xAA,
  UIO_STREAM: 0xAB,
  I2C_STM_SET: 0x60,
  I2C_STM_END: 0x00,
  UIO_STM_OUT: 0x80,
  UIO_STM_DIR: 0x40,
  UIO_STM_END: 0x20,
  UIO_CS_HIGH: 0x37,
  UIO_CS_LOW: 0x36,
  I2C_100K: 0x01,
  I2C_20K: 0x00,
};

const SPI_DATA_BYTES = CH341.PACKET_LEN - 1; // 31
// flashrom uses 32 queued IN transfers ("32 seems to produce the most stable
// throughput on Windows"); the CH341A IN FIFO overflows with a smaller window.
const URB_WINDOW = 32;
const IN_TIMEOUT_MS = 3000;
const OUT_TIMEOUT_MS = 3000;
const CMD_RETRIES = 5;
// Largest SPI read issued as one command. Clones start dropping replies when a
// single command crosses ~4 KiB, so the driver halves this on the first error.
const READ_CHUNK_BYTES = 4096;
const MIN_READ_CHUNK = 256;

function swapByte(x) {
  x = ((x >> 1) & 0x55) | ((x << 1) & 0xaa);
  x = ((x >> 2) & 0x33) | ((x << 2) & 0xcc);
  x = ((x >> 4) & 0x0f) | ((x << 4) & 0xf0);
  return x & 0xff;
}

function asU8(data) {
  if (!data) return new Uint8Array(0);
  if (data instanceof Uint8Array) return data;
  return new Uint8Array(data);
}

export class CH341Driver {
  constructor(snifferCallback) {
    this.device = null;
    this.isMock = false;
    this.snifferCb = snifferCallback;
    this.caps = 0;
    this.fwVersion = 'CH341A';
    this.uid = 'N/A';
    this.csLevel = 1;
    this.inPacketSize = CH341.PACKET_LEN;
    this.failed = false;
    this.pendingIn = new Set();
    this.pendingOut = new Set();
    this.retries = CMD_RETRIES;
    this.onRetry = null;
    this.onChunkChange = null;
    this.onReset = null;
    this.readChunkBytes = READ_CHUNK_BYTES;
    this.urbWindow = URB_WINDOW;
    this.stats = { commands: 0, chunks: 0, shortPackets: 0, timeouts: 0, retries: 0, resets: 0, drained: 0 };
    this.streamSpeed = CH341.I2C_100K;
    this.syncMode = false;
    this.expectedId = null;
    this.nandCfg = { page: 2048, oob: 64, flags: 1 };
  }

  logPacket(dir, ep, bytes, note = '', isBulkData = false) {
    if (!this.snifferCb) return;
    const mode = document.getElementById('selSnifferMode')?.value || 'cmd_only';
    if (mode === 'off') return;
    if (mode === 'cmd_only' && isBulkData) return;
    this.snifferCb(dir, ep, bytes, note);
  }

  async delay(ms) {
    await new Promise(resolve => setTimeout(resolve, ms));
  }

  async withTimeout(promise, ms, label) {
    let timer = null;
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`${label} 超时 (${ms} ms)`)), ms);
        })
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Transient USB link problems are worth retrying; protocol errors are not. */
  isLinkError(err) {
    const msg = String((err && err.message) || err || '');
    return /短包|短传输|超时|传输失败|传输已失败|timeout|stall|babble|overflow|LIBUSB|transfer/i.test(msg);
  }

  /**
   * Recover the USB link after a failed command.
   *
   * WebUSB has no "cancel transfer" API, so the IN requests that were already
   * submitted for the aborted command are still queued and would swallow the
   * reply bytes of the next one. Instead of closing the device (which can drop
   * the interface claim) we feed the device exactly as many dummy packets as
   * there are queued requests: every stale request completes on one of them and
   * the pipe is empty again. CS is deasserted first, so the dummy clocks never
   * reach the flash.
   */
  async recoverLink(probe = true) {
    this.failed = false;
    if (!this.device || this.isMock) return;

    this.stats.resets++;
    const t0 = Date.now();

    // First failure: the clone clocks SPI faster than Chrome can drain its
    // reply FIFO, so slow the SPI clock down. This is the only escalation -
    // the synchronous engine is correct but ~1.9 KB/s under WebUSB.
    if (this.streamSpeed !== CH341.I2C_20K) {
      this.streamSpeed = CH341.I2C_20K;
      this.onSpeedChange?.({ stage: 'slow', speed: 400 });
    }

    const flushed = await this.flushPendingIn();
    if (!flushed) {
      // The flush itself failed (endpoint gone). Fall back to a session cycle.
      try {
        await this.cycleSession();
      } catch (e) {
        this.failed = true;
        this.onReset?.({ ok: false, degraded: true, drained: 0, ms: Date.now() - t0, error: e.message });
        return;
      }
    }

    try {
      await this.configStream(this.streamSpeed);
      await this.setPins(true);
    } catch (e) {
      this.failed = true;
      this.onReset?.({ ok: false, ms: Date.now() - t0, error: e.message });
      return;
    }

    if (probe && this.expectedId && !(await this.probeAlignment())) {
      await this.flushPendingIn();
      try {
        await this.configStream(this.streamSpeed);
        await this.setPins(true);
      } catch (e) {}
      if (!(await this.probeAlignment())) {
        // Do not hand a shifted stream back to the caller: it would silently
        // read the wrong addresses.
        this.failed = true;
        this.onReset?.({ ok: false, degraded: true, drained: 0, ms: Date.now() - t0, error: '对齐探测失败（回复仍错位）' });
        return;
      }
    }

    this.failed = false;
    this.onReset?.({ ok: true, method: 'flush', drained: 0, ms: Date.now() - t0 });
  }

  /**
   * Satisfy every queued IN request with dummy SPI packets so none of them is
   * left behind to consume a later reply. The dummy packets are sent in small
   * batches and the loop repeats until the queue is really empty, so a dropped
   * dummy packet is compensated by the next batch.
   */
  async flushPendingIn() {
    if (!this.device) return false;
    if (!this.pendingIn.size) return true;

    // Deassert CS so the dummy clocks are ignored by the flash chip.
    try { await this.setCs(false); } catch (e) { return false; }

    for (let round = 0; round < 24 && this.pendingIn.size > 0; round++) {
      const pending = [...this.pendingIn];
      const k = Math.min(pending.length, 8);
      const buf = new Uint8Array(k * CH341.PACKET_LEN);
      for (let i = 0; i < k; i++) {
        const base = i * CH341.PACKET_LEN;
        buf[base] = CH341.SPI_STREAM;
        buf.fill(0xff, base + 1, base + CH341.PACKET_LEN);
      }
      try {
        await this.transferOutRaw(buf);
      } catch (e) {
        return false;
      }
      await Promise.race([
        Promise.allSettled(pending.slice(0, k)),
        this.delay(300)
      ]);
    }

    const clean = this.pendingIn.size === 0;
    this.pendingIn.clear();
    return clean;
  }

  /** Close/open the device session: cancels every queued bulk transfer. */
  async cycleSession() {
    try {
      await this.withTimeout(this.device.close(), 2000, 'CH341A 关闭设备');
    } catch (e) {}
    if (!this.device.opened) {
      await this.withTimeout(this.device.open(), 3000, 'CH341A 打开设备');
    }
    await this.restoreInterface();
  }

  /**
   * Read and discard whatever the CH341A still has queued. A read that times
   * out means the FIFO is empty; that read is cancelled by close().
   */
  async drainDeviceFifo(maxReads = 400, timeoutMs = 150) {
    if (!this.device) return 0;
    let total = 0;
    for (let i = 0; i < maxReads; i++) {
      let res;
      try {
        res = await this.withTimeout(
          this.device.transferIn(CH341.EP_NUM, this.inPacketSize || CH341.PACKET_LEN),
          timeoutMs, 'CH341A 排空设备'
        );
      } catch (e) {
        break;
      }
      const n = res?.data?.byteLength ?? 0;
      if (!n) break;
      total += n;
    }
    return total;
  }

  /** Compare a JEDEC read with the ID seen at connect time. */
  async probeAlignment() {
    if (!this.expectedId) return true;
    this.failed = false;
    try {
      const rx = await this.spiSendCommand(new Uint8Array([0x9f, 0xff, 0xff, 0xff, 0xff]), 0, true);
      if (!rx || rx.length < 5) return false;
      for (let i = 0; i < 4; i++) {
        if (rx[i + 1] !== this.expectedId[i]) return false;
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  /** Poll RDSR until the NOR chip is idle (bit0 = WIP). */
  async waitNorReady(timeoutMs = 5000) {
    const t0 = Date.now();
    for (;;) {
      let busy = false;
      try {
        const rx = await this.spiSendCommand(new Uint8Array([0x05, 0xff]), 0, true);
        busy = rx.length >= 2 && (rx[1] & 0x01) !== 0;
      } catch (e) {
        return false;
      }
      if (!busy) return true;
      if (Date.now() - t0 > timeoutMs) return false;
      await this.delay(10);
    }
  }

  async restoreInterface() {
    if (this.device.configuration === null) await this.device.selectConfiguration(1);
    // Already-claimed is fine; a real failure surfaces on the first transfer.
    try { await this.device.claimInterface(0); } catch (e) {}
    try { await this.device.clearHalt('out', CH341.EP_NUM); } catch (e) {}
    try { await this.device.clearHalt('in', CH341.EP_NUM); } catch (e) {}
    await this.configStream(this.streamSpeed);
    await this.setPins(true);
  }

  /**
   * Run one SPI command, recovering the USB link and retrying on transient
   * short-packet / timeout failures. The CH341A clones drop packets under
   * sustained load, so a retry is the only reliable way to finish a full chip.
   */
  async withRetry(label, fn) {
    const attempts = Math.max(1, this.retries | 0);
    let lastErr = null;
    // A previous command may have left the link in a failed state. Try to
    // recover once before starting, so a new user action does not require a
    // physical replug.
    if (this.failed) await this.recoverLink(false);
    for (let i = 0; i < attempts; i++) {
      try {
        return await fn(i);
      } catch (err) {
        lastErr = err;
        if (!this.isLinkError(err)) throw err;
        this.failed = true;
        if (i + 1 >= attempts) break;
        this.stats.retries++;
        this.onRetry?.({ label, attempt: i + 1, retries: attempts, error: err });
        await this.delay(50 * (i + 1));
        await this.recoverLink(false);
      }
    }
    throw new Error(`${label} 失败 (共尝试 ${attempts} 次): ${lastErr.message}`);
  }

  async connectWebUSB() {
    if (!navigator.usb) {
      throw new Error('当前浏览器不支持 WebUSB API，请使用 Chrome / Edge。');
    }
    const dev = await navigator.usb.requestDevice({
      filters: [{ vendorId: CH341.VID, productId: CH341.PID }]
    });
    await dev.open();

    if (dev.configuration === null) {
      await dev.selectConfiguration(1);
    }
    await dev.claimInterface(0);
    this.device = dev;
    this.isMock = false;
    this.failed = false;
    try { await dev.clearHalt('out', CH341.EP_NUM); } catch (e) {}
    try { await dev.clearHalt('in', CH341.EP_NUM); } catch (e) {}
    try {
      const iface = dev.configuration?.interfaces?.[0]?.alternates?.[0];
      const ep = iface?.endpoints?.find(e => e.endpointNumber === 2 && e.direction === 'in');
      if (ep?.packetSize) this.inPacketSize = ep.packetSize;
    } catch (e) {}

    await this.delay(20);
    const init = async () => {
      await this.configStream(this.streamSpeed);
      await this.setPins(true);
    };

    try {
      await init();
    } catch (firstErr) {
      // Some Windows/Linux sessions leave the bulk endpoints halted. Reset,
      // reclaim and retry once before reporting a connection failure.
      try {
        await dev.reset();
        await this.delay(300);
        if (dev.configuration === null) await dev.selectConfiguration(1);
        await dev.claimInterface(0);
        try { await dev.clearHalt('out', CH341.EP_NUM); } catch (e) {}
        try { await dev.clearHalt('in', CH341.EP_NUM); } catch (e) {}
        await init();
      } catch (retryErr) {
        throw new Error(`CH341A 初始化失败: ${firstErr.message} / 重试: ${retryErr.message}`);
      }
    }
  }

  async connectMock() {
    throw new Error('CH341A 模式需要连接真实硬件；无硬件测试请切换到「硬件仿真器」。');
  }

  async disconnect() {
    if (!this.device) return;
    try { await this.setPins(false); } catch (e) {}
    if (!this.isMock) {
      try { await this.device.releaseInterface(0); } catch (e) {}
      try { await this.device.close(); } catch (e) {}
    }
    this.device = null;
    this.failed = false;
    this.pendingIn.clear();
    this.pendingOut.clear();
  }

  async transferOutRaw(data) {
    if (!this.device) throw new Error('CH341A 未连接');
    const bytes = asU8(data);
    const outChunk = 65536;
    for (let off = 0; off < bytes.length; off += outChunk) {
      const chunk = bytes.subarray(off, Math.min(off + outChunk, bytes.length));
      let result;
      const transfer = this.device.transferOut(CH341.EP_NUM, chunk);
      this.pendingOut.add(transfer);
      transfer.then(
        () => this.pendingOut.delete(transfer),
        () => this.pendingOut.delete(transfer)
      );
      try {
        result = await this.withTimeout(
          transfer, OUT_TIMEOUT_MS, `CH341A OUT (${chunk.length} B)`
        );
      } catch (err) {
        this.failed = true;
        throw new Error(`CH341A OUT 传输失败 (${chunk.length} B): ${err.message}`);
      }
      if (result && result.status && result.status !== 'ok') {
        throw new Error(`CH341A OUT 传输失败 (${chunk.length} B): ${result.status}`);
      }
      if (result && typeof result.bytesWritten === 'number' && result.bytesWritten !== chunk.length) {
        throw new Error(`CH341A OUT 短传输: 期望 ${chunk.length} B, 实际 ${result.bytesWritten} B`);
      }
    }
  }

  async transferInRaw(length) {
    if (!this.device) throw new Error('CH341A 未连接');
    let result;
    const transfer = this.device.transferIn(CH341.EP_NUM, length);
    this.pendingIn.add(transfer);
    transfer.then(
      () => this.pendingIn.delete(transfer),
      () => this.pendingIn.delete(transfer)
    );
    try {
      result = await this.withTimeout(
        transfer, IN_TIMEOUT_MS, `CH341A IN (${length} B)`
      );
    } catch (err) {
      this.failed = true;
      this.stats.timeouts++;
      throw new Error(`CH341A IN 传输失败 (${length} B): ${err.message}`);
    }
    if (result && result.status && result.status !== 'ok') {
      throw new Error(`CH341A IN 传输失败 (${length} B): ${result.status}`);
    }
    if (!result || !result.data) return new Uint8Array(0);
    return new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength);
  }

  async configStream(speed) {
    const buf = new Uint8Array([
      CH341.I2C_STREAM,
      CH341.I2C_STM_SET | (speed & 0x07),
      CH341.I2C_STM_END
    ]);
    await this.transferOutRaw(buf);
  }

  async setPins(enable) {
    const buf = new Uint8Array([
      CH341.UIO_STREAM,
      CH341.UIO_STM_OUT | CH341.UIO_CS_HIGH,
      CH341.UIO_STM_DIR | (enable ? 0x3f : 0x00),
      CH341.UIO_STM_END
    ]);
    await this.transferOutRaw(buf);
    this.csLevel = 1;
  }

  async setCs(level) {
    this.csLevel = level ? 1 : 0;
    const value = level ? CH341.UIO_CS_HIGH : CH341.UIO_CS_LOW;
    // Same 4-byte UIO packet as ufprog's ch341_spi_set_cs().
    await this.transferOutRaw(new Uint8Array([
      CH341.UIO_STREAM,
      CH341.UIO_STM_OUT | value,
      CH341.UIO_STM_DIR | 0x3f,
      CH341.UIO_STM_END
    ]));
  }

  /**
   * Send one SPI command with optional read phase.
   *
   * writeBytes: MOSI bytes (bit order is reversed on the wire)
   * readCount:  number of MISO bytes to return
   */
  async spiSendCommand(writeBytes, readCount = 0, returnEcho = false) {
    if (this.failed) throw new Error('CH341A 传输已失败，请断开并重新连接设备');
    this.stats.commands++;
    const tx = asU8(writeBytes);
    const writeCount = tx.length;
    const total = writeCount + readCount;
    if (total === 0) return new Uint8Array(0);

    // Fallback engine: one packet out, its reply in, then the next packet.
    // This is exactly what ufprog does and never overruns the CH341A FIFO.
    if (this.syncMode) return this.spiSendCommandSync(tx, readCount, returnEcho);

    const packets = Math.ceil(total / SPI_DATA_BYTES);
    const out = new Uint8Array(CH341.PACKET_LEN + packets * CH341.PACKET_LEN);

    // First 32-byte packet: deassert CS, insert a small delay, then assert CS.
    // This mirrors pluck_cs() in flashrom's ch341a_spi.c.
    out[0] = CH341.UIO_STREAM;
    out[1] = CH341.UIO_STM_OUT | CH341.UIO_CS_HIGH;
    out[2] = CH341.UIO_STM_OUT | CH341.UIO_CS_HIGH;
    out[3] = CH341.UIO_STM_OUT | CH341.UIO_CS_HIGH;
    out[4] = CH341.UIO_STM_OUT | CH341.UIO_CS_LOW;
    out[5] = CH341.UIO_STM_END;

    let writeOff = 0;
    let writeLeft = writeCount;
    let readLeft = readCount;
    for (let p = 0; p < packets; p++) {
      const base = CH341.PACKET_LEN + p * CH341.PACKET_LEN;
      out[base] = CH341.SPI_STREAM;

      const writeNow = Math.min(SPI_DATA_BYTES, writeLeft);
      for (let i = 0; i < writeNow; i++) {
        out[base + 1 + i] = swapByte(tx[writeOff++]);
      }
      const readNow = Math.min(SPI_DATA_BYTES - writeNow, readLeft);
      for (let i = 0; i < readNow; i++) {
        out[base + 1 + writeNow + i] = 0xff;
      }
      writeLeft -= writeNow;
      readLeft -= readNow;
    }

    // The final packet may only be partially used. This length calculation is
    // the same as flashrom: 32-byte CS packet + 1 command byte per packet +
    // one byte for every SPI byte transferred.
    const usedOutLength = CH341.PACKET_LEN + packets + writeCount + readCount;
    const outSlice = out.subarray(0, usedOutLength);

    this.logPacket('OUT', 'EP2(0x02)', outSlice.subarray(0, Math.min(32, outSlice.length)),
      `CH341A SPI cmd=${tx.length}B read=${readCount}B`, total > 64);

    // The CH341A has small internal buffers. Start draining IN transfers before
    // the OUT transfer finishes, otherwise large reads can deadlock.
    // Start the OUT transfer first, then drain IN concurrently. This matches
    // flashrom's scheduling and avoids Windows USB stacks holding IN URBs
    // before the command has been submitted.
    const outPromise = this.transferOutRaw(outSlice);
    const inPromise = this.readSpiReply(total);
    // If one side fails first the other one may still reject later; keep those
    // rejections handled so they don't surface as unhandled promise errors.
    outPromise.catch(() => {});
    inPromise.catch(() => {});
    const [, inBuf] = await Promise.all([outPromise, inPromise]);

    // Full-duplex helpers such as spiXfer() use the bytes clocked in while the
    // MOSI bytes were shifted out. Read-phase commands use the bytes after
    // writeCount instead.
    const resultLen = returnEcho ? writeCount : readCount;
    const rx = new Uint8Array(resultLen);
    const srcOff = returnEcho ? 0 : writeCount;
    for (let i = 0; i < resultLen; i++) {
      rx[i] = swapByte(inBuf[srcOff + i] ?? 0xff);
    }
    if (resultLen > 0) {
      this.logPacket('IN', 'EP2(0x82)', rx.subarray(0, Math.min(32, rx.length)),
        `CH341A SPI reply=${resultLen}B`, resultLen > 64);
    }
    return rx;
  }

  /**
   * Synchronous SPI engine, modelled on ufprog's ch341_spi_fdx_xfer():
   * send one 0xA8 packet (command byte + up to 31 data bytes), wait for that
   * packet's 31-byte reply, then send the next one. The CH341A's reply FIFO is
   * only a couple of packets deep, so pipelining a whole command overruns it
   * and the device silently drops packets.
   */
  async spiSendCommandSync(tx, readCount, returnEcho) {
    const writeCount = tx.length;
    const total = writeCount + readCount;
    const mos = new Uint8Array(total);
    mos.set(tx, 0);
    if (readCount > 0) mos.fill(0xff, writeCount);
    const miso = new Uint8Array(total);

    await this.setCs(true);
    try {
      for (let off = 0; off < total; off += SPI_DATA_BYTES) {
        const n = Math.min(SPI_DATA_BYTES, total - off);
        const pkt = new Uint8Array(1 + n);
        pkt[0] = CH341.SPI_STREAM;
        for (let i = 0; i < n; i++) pkt[1 + i] = swapByte(mos[off + i]);

        await this.transferOutRaw(pkt);
        const rep = await this.transferInRaw(n);
        if (rep.length < n) {
          throw new Error(
            `CH341A IN 短包: 期望 ${n} B, 实际 ${rep.length} B (offset ${off}/${total}, 同步模式)`
          );
        }
        for (let i = 0; i < n; i++) miso[off + i] = swapByte(rep[i]);
      }
    } finally {
      try { await this.setCs(false); } catch (e) {}
    }

    const resultLen = returnEcho ? writeCount : readCount;
    const srcOff = returnEcho ? 0 : writeCount;
    return miso.slice(srcOff, srcOff + resultLen);
  }

  async readSpiReply(total) {
    // The CH341A returns 31 SPI data bytes per 32-byte packet, i.e. every
    // reply is a short packet. Request the endpoint's full packet size and keep
    // only the expected payload bytes (flashrom asks for min(31, left), but
    // requesting a non-multiple of wMaxPacketSize is rejected by some Windows
    // USB stacks, so stay on the packet boundary).
    const inRequestLen = this.inPacketSize || CH341.PACKET_LEN;
    const inBuf = new Uint8Array(total);
    let inOff = 0;
    const t0 = performance.now();
    const hist = new Map();
    const chunkSizes = [];
    let remaining = total;
    while (remaining > 0) {
      const n = Math.min(SPI_DATA_BYTES, remaining);
      chunkSizes.push(n);
      remaining -= n;
    }

    // Sliding window: keep up to URB_WINDOW IN transfers queued at all times
    // instead of waiting for a whole batch. This mirrors rflasher/flashprog and
    // keeps the CH341A IN FIFO drained continuously on Windows.
    const pending = new Map();
    const completed = new Map();
    let nextSubmit = 0;
    let nextConsume = 0;

    const submitMore = () => {
      while (pending.size < this.urbWindow && nextSubmit < chunkSizes.length) {
        const idx = nextSubmit++;
        const expected = chunkSizes[idx];
        pending.set(idx, this.transferInRaw(inRequestLen).then(
          chunk => ({ idx, chunk, expected }),
          error => ({ idx, error, expected })
        ));
      }
    };

    submitMore();
    while (pending.size > 0) {
      const done = await Promise.race(pending.values());
      pending.delete(done.idx);
      if (done.error) throw done.error;
      completed.set(done.idx, done);

      while (completed.has(nextConsume)) {
        const item = completed.get(nextConsume);
        completed.delete(nextConsume);
        hist.set(item.chunk.length, (hist.get(item.chunk.length) || 0) + 1);
        if (item.chunk.length < item.expected) {
          this.stats.shortPackets++;
          const tail = total % SPI_DATA_BYTES || SPI_DATA_BYTES;
          const summary = [...hist.entries()].map(([n, c]) => `${n}B×${c}`).join(' ');
          const looksTail = item.chunk.length === tail;
          throw new Error(
            `CH341A IN 短包: index=${nextConsume}/${chunkSizes.length}, total=${total} B, ` +
            `期望 ${item.expected} B, 实际 ${item.chunk.length} B, 已收 ${inOff} B, ` +
            `用时 ${Math.round(performance.now() - t0)} ms, 包长分布 [${summary}]` +
            (looksTail ? `, 实际长度等于尾包长度(${tail} B) → 回复被提前/错位` : '')
          );
        }
        const take = Math.min(item.expected, total - inOff);
        if (take > 0) {
          inBuf.set(item.chunk.subarray(0, take), inOff);
          inOff += take;
        }
        nextConsume++;
      }
      submitMore();
    }

    // Be defensive if the device returned a short transfer.
    while (inOff < total) {
      const chunk = await this.transferInRaw(inRequestLen);
      if (!chunk.length) break;
      const take = Math.min(chunk.length, total - inOff);
      inBuf.set(chunk.subarray(0, take), inOff);
      inOff += take;
    }
    return inBuf;
  }

  async spiXfer(txBytes) {
    // Full-duplex: each MOSI byte has a simultaneous MISO byte. This matches
    // the CH552 driver's spiXfer() semantics used by detect/status polling.
    const cmd = txBytes && txBytes.length ? `0x${txBytes[0].toString(16).padStart(2, '0')}` : '?';
    try {
      const rx = await this.withRetry(`SPI 全双工 cmd=${cmd}`, () => this.spiSendCommand(txBytes, 0, true));
      if (!this.expectedId && txBytes && txBytes[0] === 0x9f && rx.length >= 5) {
        this.expectedId = rx.slice(1, 5);
      }
      return rx;
    } catch (err) {
      throw new Error(`${err.message} [spiXfer cmd=${cmd}]`);
    }
  }

  async spiWriteNoReply(bytes) {
    await this.spiSendCommand(bytes, 0);
  }

  async streamRead(prefixBytes, count) {
    const prefix = asU8(prefixBytes);
    if (count <= 0) return new Uint8Array(0);
    // A previous command may have left the link failed; recover before the
    // first chunk so a new user action does not need a physical replug.
    if (this.failed) await this.recoverLink(true);

    const op = prefix[0];
    const addrBytes = op === 0x13 ? 4 : 3;
    const isNorRead = (op === 0x03 || op === 0x13) && prefix.length >= 1 + addrBytes;
    if (!isNorRead) {
      return this.withRetry(`读 ${count}B`, () => this.spiSendCommand(prefix, count));
    }

    let addr = 0;
    for (let i = 0; i < addrBytes; i++) addr = (addr << 8) | prefix[1 + i];

    // Some CH341A clones stop answering once a single SPI command crosses a
    // ~4 KiB boundary (short packet at packet 128). Start at 4 KiB and halve
    // the chunk on the first link error, then keep the working size for the
    // rest of the session. flashrom/rflasher use 4 KiB unconditionally.
    const out = new Uint8Array(count);
    let off = 0;
    let fails = 0;
    while (off < count) {
      const len = Math.min(this.readChunkBytes, count - off);
      const a = addr + off;
      const chunkPrefix = prefix.slice();
      if (addrBytes === 4) {
        chunkPrefix[1] = (a >>> 24) & 0xff;
        chunkPrefix[2] = (a >>> 16) & 0xff;
        chunkPrefix[3] = (a >>> 8) & 0xff;
        chunkPrefix[4] = a & 0xff;
      } else {
        chunkPrefix[1] = (a >>> 16) & 0xff;
        chunkPrefix[2] = (a >>> 8) & 0xff;
        chunkPrefix[3] = a & 0xff;
      }

      let part;
      try {
        part = await this.spiSendCommand(chunkPrefix, len);
      } catch (err) {
        if (!this.isLinkError(err)) throw err;
        this.failed = true;
        if (this.readChunkBytes > MIN_READ_CHUNK) {
          this.readChunkBytes = Math.max(MIN_READ_CHUNK, this.readChunkBytes >> 1);
          this.onChunkChange?.(this.readChunkBytes, err);
          await this.recoverLink(true);
          continue;
        }
        fails++;
        if (fails >= this.retries) {
          throw new Error(`读 0x${a.toString(16)} ${len}B 失败 (共尝试 ${fails} 次): ${err.message}`);
        }
        this.stats.retries++;
        this.onRetry?.({ label: `读 0x${a.toString(16)} ${len}B`, attempt: fails, retries: this.retries, error: err });
        await this.delay(50 * fails);
        await this.recoverLink(true);
        continue;
      }
      fails = 0;
      this.stats.chunks++;
      out.set(part, off);
      off += len;
    }
    return out;
  }

  /**
   * Send a write command.
   *
   * opts.wren: re-issue WREN (0x06) before every attempt. Program/erase
   * commands clear the write-enable latch on the chip, so a retried command
   * would otherwise be ignored silently.
   */
  async streamWrite(prefixBytes, dataBytes, opts = {}) {
    const prefix = asU8(prefixBytes);
    const data = asU8(dataBytes);
    const buf = new Uint8Array(prefix.length + data.length);
    buf.set(prefix, 0);
    buf.set(data, prefix.length);
    const cmd = prefix.length ? `0x${prefix[0].toString(16).padStart(2, '0')}` : '?';
    const run = async attempt => {
      if (opts.wren) {
        // A previous attempt may still be programming the page; WREN is
        // ignored while the chip is busy, which would silently skip the retry.
        if (attempt > 0) await this.waitNorReady();
        await this.spiSendCommand(new Uint8Array([0x06]), 0);
      }
      await this.spiSendCommand(buf, 0);
    };
    try {
      await this.withRetry(`写 cmd=${cmd} ${data.length}B`, run);
    } catch (err) {
      throw new Error(`${err.message} [streamWrite cmd=${cmd} data=${data.length}B]`);
    }
  }

  async ping() {
    return 1;
  }

  async getInfo() {
    return {
      status: 0,
      vid: CH341.VID,
      pid: CH341.PID,
      fwVersion: 'CH341A',
      spiMode: 0,
      spiDiv: 2
    };
  }

  async getCaps() {
    this.caps =
      CH552_CONST.CAP_STREAM |
      CH552_CONST.CAP_SPI_XFER |
      CH552_CONST.CAP_SPI_CFG |
      CH552_CONST.CAP_NOR_ACCEL |
      CH552_CONST.CAP_NAND_ACCEL;
    return {
      status: 0,
      caps: this.caps,
      maxFrame: CH341.PACKET_LEN,
      maxPrefix: SPI_DATA_BYTES,
      protoVer: 1
    };
  }

  async queryEp0Status() {
    throw new Error('CH341A 不支持 EP0 厂商诊断 (bRequest=0x42)');
  }

  async setSpiCfg() {
    // CH341A SPI clock is fixed by the bridge; applySpiConfig() is a no-op here.
  }

  async pollWip() {
    for (let i = 0; i < 1000; i++) {
      const rx = await this.spiXfer([0x05, 0x00]);
      if ((rx[1] & 0x01) === 0) return;
      await this.delay(1);
    }
    throw new Error('CH341A: NOR 忙等待超时 (WIP)');
  }

  async norEraseAccel(addr, len) {
    const sector = 4096;
    let done = 0;
    for (let off = 0; off < len; off += sector) {
      const a = addr + off;
      const n = Math.min(sector, len - off);
      await this.spiSendCommand([0x06], 0); // WREN
      await this.spiSendCommand([0x20, (a >>> 16) & 0xff, (a >>> 8) & 0xff, a & 0xff], 0);
      await this.pollWip();
      done += n;
    }
    return done;
  }

  async norProgramAccel(addr, dataBytes) {
    const data = asU8(dataBytes);
    let pos = 0;
    while (pos < data.length) {
      const curAddr = addr + pos;
      const pageOff = curAddr & 0xff;
      const n = Math.min(256 - pageOff, data.length - pos);

      await this.spiSendCommand([0x06], 0); // WREN
      const head = [0x02, (curAddr >>> 16) & 0xff, (curAddr >>> 8) & 0xff, curAddr & 0xff];
      const frame = new Uint8Array(head.length + n);
      frame.set(head, 0);
      frame.set(data.subarray(pos, pos + n), head.length);
      await this.spiSendCommand(frame, 0);
      await this.pollWip();
      pos += n;
    }
    return data.length;
  }

  async nandSetCfg(page, oob, flags) {
    this.nandCfg = { page, oob, flags };
  }

  async pollNandOip() {
    for (let i = 0; i < 1000; i++) {
      const rx = await this.spiXfer([0x0f, 0xc0, 0x00]);
      const status = rx[2] ?? 0;
      if ((status & 0x01) === 0) {
        if (status & 0x0c) {
          throw new Error(`CH341A: NAND 操作失败 (C0h=0x${status.toString(16)})`);
        }
        return;
      }
      await this.delay(1);
    }
    throw new Error('CH341A: NAND 忙等待超时 (OIP)');
  }

  async nandReadPagesAccel(pageAddr, npages, stride) {
    const out = new Uint8Array(npages * stride);
    for (let i = 0; i < npages; i++) {
      const page = pageAddr + i;
      await this.spiSendCommand([0x13, (page >>> 16) & 0xff, (page >>> 8) & 0xff, page & 0xff], 0);
      await this.pollNandOip();
      const raw = await this.spiSendCommand([0x03, 0x00, 0x00, 0x00], stride);
      out.set(raw, i * stride);
    }
    return out;
  }

  async nandProgramPagesAccel(pageAddr, npages, rawPageData) {
    const raw = asU8(rawPageData);
    const stride = this.nandCfg.page + this.nandCfg.oob;
    await this.spiSendCommand([0x1f, 0xa0, 0x00], 0); // unlock all blocks

    for (let i = 0; i < npages; i++) {
      const page = pageAddr + i;
      await this.spiSendCommand([0x06], 0); // WREN
      const load = new Uint8Array(3 + stride);
      load[0] = 0x02; // program load
      load[1] = 0x00;
      load[2] = 0x00;
      load.set(raw.subarray(i * stride, i * stride + stride), 3);
      await this.spiSendCommand(load, 0);
      await this.spiSendCommand([0x10, (page >>> 16) & 0xff, (page >>> 8) & 0xff, page & 0xff], 0);
      await this.pollNandOip();
    }
    return npages;
  }

  async gpioWrite() {
    throw new Error('CH341A SPI 模式暂不支持 GPIO 操作');
  }

  async gpioRead() {
    throw new Error('CH341A SPI 模式暂不支持 GPIO 操作');
  }

  async i2cProbe() {
    throw new Error('CH341A SPI 模式暂不支持 I2C 扫描');
  }

  async i2cSetCfg() {
    throw new Error('CH341A SPI 模式暂不支持 I2C 配置');
  }

  async i2cRead() {
    throw new Error('CH341A SPI 模式暂不支持 I2C 读取');
  }

  async i2cWrite() {
    throw new Error('CH341A SPI 模式暂不支持 I2C 写入');
  }
}
