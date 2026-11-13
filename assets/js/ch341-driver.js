import { CH552_CONST } from './constants.js';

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
};

const SPI_DATA_BYTES = CH341.PACKET_LEN - 1; // 31
const URB_WINDOW = 32;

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

    await this.delay(20);
    await this.configStream(CH341.I2C_100K);
    await this.setPins(true);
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
  }

  async transferOutRaw(data) {
    if (!this.device) throw new Error('CH341A 未连接');
    const bytes = asU8(data);
    for (let off = 0; off < bytes.length; off += 65536) {
      const chunk = bytes.subarray(off, Math.min(off + 65536, bytes.length));
      const result = await this.device.transferOut(CH341.EP_NUM, chunk);
      if (result && result.status && result.status !== 'ok') {
        throw new Error(`CH341A OUT 传输失败: ${result.status}`);
      }
    }
  }

  async transferInRaw(length) {
    if (!this.device) throw new Error('CH341A 未连接');
    const result = await this.device.transferIn(CH341.EP_NUM, length);
    if (result && result.status && result.status !== 'ok') {
      throw new Error(`CH341A IN 传输失败: ${result.status}`);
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
    await this.transferOutRaw(new Uint8Array([
      CH341.UIO_STREAM,
      CH341.UIO_STM_OUT | value,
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
    const tx = asU8(writeBytes);
    const writeCount = tx.length;
    const total = writeCount + readCount;
    if (total === 0) return new Uint8Array(0);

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
    const [inBuf] = await Promise.all([
      this.readSpiReply(total),
      this.transferOutRaw(outSlice)
    ]);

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

  async readSpiReply(total) {
    // Intermediate CH341 packets always carry 31 data bytes; only the final
    // packet can be short.
    const inBuf = new Uint8Array(total);
    let inOff = 0;
    const chunkSizes = [];
    let remaining = total;
    while (remaining > 0) {
      const n = Math.min(SPI_DATA_BYTES, remaining);
      chunkSizes.push(n);
      remaining -= n;
    }

    for (let i = 0; i < chunkSizes.length; i += URB_WINDOW) {
      const batch = chunkSizes.slice(i, i + URB_WINDOW);
      const results = await Promise.all(batch.map(n => this.transferInRaw(n)));
      for (const chunk of results) {
        const take = Math.min(chunk.length, total - inOff);
        if (take > 0) {
          inBuf.set(chunk.subarray(0, take), inOff);
          inOff += take;
        }
      }
    }

    // Be defensive if the device returned a short transfer.
    while (inOff < total) {
      const chunk = await this.transferInRaw(Math.min(SPI_DATA_BYTES, total - inOff));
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
    return this.spiSendCommand(txBytes, 0, true);
  }

  async spiWriteNoReply(bytes) {
    await this.spiSendCommand(bytes, 0);
  }

  async streamRead(prefixBytes, count) {
    return this.spiSendCommand(prefixBytes, count);
  }

  async streamWrite(prefixBytes, dataBytes) {
    const prefix = asU8(prefixBytes);
    const data = asU8(dataBytes);
    const buf = new Uint8Array(prefix.length + data.length);
    buf.set(prefix, 0);
    buf.set(data, prefix.length);
    await this.spiSendCommand(buf, 0);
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
