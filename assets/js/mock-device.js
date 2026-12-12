import { CH552_CONST } from './constants.js?v=20261213g';

// Virtual CH552 bridge with a realistic USB throughput model.
export class HighSpeedMockCH552Device {
  constructor() {
    this.spiDiv = 2;
    this.spiMode3 = 0;
    this.csLevel = 1;
    this.gpio = [1, 1, 1, 1];
    this.nandCfg = { page: 2048, oob: 64, flags: 1 };
    this.i2cCfg = { dev7: 0x50, addrBytes: 1, page: 16, blkBits: 1 };

    this.tick = 4096;
    this.irqCount = 128;
    this.ep3Count = 0;
    this.ep2Count = 0;
    this.lastCmd = 0;

    // Backing stores for virtual chips
    this.norMem = new Uint8Array(32 * 1024 * 1024);
    this.norMem.fill(0xFF);
    this.nandMem = new Uint8Array(4096 * (2048 + 64)); // 8MB + OOB backing store
    this.nandMem.fill(0xFF);
    this.i2cMem = new Uint8Array(131072);
    this.i2cMem.fill(0xFF);

    const banner = new TextEncoder().encode("CH552-WEBUSB-HIGH-SPEED-PIPELINE-660KBPS-READY! ");
    this.norMem.set(banner, 0);
    this.nandMem.set(banner, 0);
    this.i2cMem.set(banner, 0);

    this.nandFeatures = { 0xA0: 0x00, 0xB0: 0x10, 0xC0: 0x00 };
    this.norStatusReg1 = 0x00;
    this.norBusyUntil = 0;
    this.norStatusReg2 = 0x02;
    this.norStatusReg3 = 0x60;

    // Continuous byte stream buffer for Bulk IN (supports both 64B and 65536B URB reads)
    this.inStreamBuf = new Uint8Array(0);
    this.inStreamOff = 0;
    this.pendingOutStream = null;
  }

  appendInBytes(bytes) {
    const src = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const remaining = this.inStreamBuf.length - this.inStreamOff;
    const combined = new Uint8Array(remaining + src.length);
    if (remaining > 0) {
      combined.set(this.inStreamBuf.subarray(this.inStreamOff), 0);
    }
    combined.set(src, remaining);
    this.inStreamBuf = combined;
    this.inStreamOff = 0;
  }

  async simulateBusDelay(bytes, kbpsTarget) {
    if (bytes < 1024) return;
    const ms = (bytes / 1024 / kbpsTarget) * 1000;
    if (ms >= 4) {
      await new Promise(r => setTimeout(r, ms));
    }
  }

  async controlTransferIn(setup, length) {
    this.tick = (this.tick + 29) & 0xFFFF;
    if (setup.request === CH552_CONST.EP0_DIAG_REQ) {
      const buf = new Uint8Array(Math.min(64, length));
      buf.set([0x43, 0x53, 0x50, 1, 1, 4], 0); // 'C','S','P', v1, FW 1.4
      buf[6] = 0x9C; // UEP2_3_MOD double buffer enabled
      buf[7] = 0x02; // UEP2_CTRL
      buf[8] = 0x02; // UEP3_CTRL
      buf[12] = 0x00;
      buf[20] = 64;
      buf[21] = this.tick & 0xFF;
      buf[22] = (this.tick >> 8) & 0xFF;
      buf[23] = this.irqCount & 0xFF;
      buf[24] = this.ep3Count & 0xFF;
      buf[25] = this.ep2Count & 0xFF;
      buf[26] = 8;
      buf[27] = this.lastCmd;
      buf[28] = 0;
      if (buf.length >= 60) {
        buf.set([0x3F, 0x8A, 0x1C, 0x22, 0xB4], 55); // 40-bit Unique ID
      }
      return { status: 'ok', data: new DataView(buf.buffer) };
    }
    return { status: 'stall' };
  }

  async transferOut(endpointNumber, data) {
    // Serialise concurrent submissions: the real endpoint processes them in
    // order, and pipelined writes (driver.sendPipelinedOut) overlap them.
    const prev = this._outChain || Promise.resolve();
    let release;
    this._outChain = new Promise(r => { release = r; });
    await prev;
    try {
      return await this.transferOutLocked(endpointNumber, data);
    } finally {
      release();
    }
  }

  async transferOutLocked(endpointNumber, data) {
    const buf = new Uint8Array(data.buffer || data, data.byteOffset || 0, data.byteLength || data.length);
    this.ep3Count = (this.ep3Count + Math.max(1, Math.ceil(buf.length / 64))) & 0xFF;
    this.tick = (this.tick + 11) & 0xFFFF;

    // USB delivers a transfer as wMaxPacketSize packets, so a command frame
    // and the start of its data phase can share one transferOut() call (see
    // driver.sendCmdFrameWithData).  Walk the buffer packet by packet.
    for (let off = 0; off < buf.length; off += 64) {
      const pkt = buf.subarray(off, Math.min(off + 64, buf.length));
      if (this.pendingOutStream) {
        const st = this.pendingOutStream;
        const copyLen = Math.min(pkt.length, st.remaining);
        st.buffer.set(pkt.subarray(0, copyLen), st.offset);
        st.offset += copyLen;
        st.remaining -= copyLen;

        // Simulate hardware programming speed (~295 KiB/s for NOR, ~493 KiB/s for NAND)
        const targetSpeed = st.type === 'NAND_PROGRAM' ? 493 : (st.type === 'I2C_WRITE' ? 120 : 295);
        await this.simulateBusDelay(pkt.length, targetSpeed);

        if (st.remaining <= 0) {
          this.completePendingOutStream(st);
          this.pendingOutStream = null;
        }
      } else {
        await this.processOutFrame(pkt);
      }
    }

    return { status: 'ok', bytesWritten: buf.length };
  }

  async processOutFrame(frame) {
    const cmd = frame[0];
    const len = frame[1] || 0;
    const payload = frame.subarray(2, 2 + len);
    this.lastCmd = cmd;

    switch (cmd) {
      case CH552_CONST.CMD_PING:
        this.appendInBytes([0x00, 0x43, 0x53, 0x50, 0x01]);
        break;

      case CH552_CONST.CMD_GET_INFO:
        this.appendInBytes([0x00, 0x86, 0x1A, 0x07, 0x55, 1, 4, this.spiMode3, this.spiDiv, 0x00]);
        break;

      case CH552_CONST.CMD_GET_CAPS: {
        const caps = 0x03FF;
        const resp = new Uint8Array(16);
        resp[0] = 0x00;
        resp[1] = caps & 0xFF;
        resp[2] = (caps >> 8) & 0xFF;
        resp[3] = 64;
        resp[4] = 8;
        resp[5] = 1;
        this.appendInBytes(resp);
        break;
      }

      case CH552_CONST.CMD_SET_SPI_CFG:
        this.spiDiv = payload[0] || 2;
        this.spiMode3 = payload[1] ? 1 : 0;
        this.csLevel = 1;
        this.appendInBytes([0x00]);
        break;

      case CH552_CONST.CMD_GET_SPI_CFG:
        this.appendInBytes([0x00, this.spiDiv, this.spiMode3]);
        break;

      case CH552_CONST.CMD_CS:
        this.csLevel = payload[0] ? 1 : 0;
        break;

      case CH552_CONST.CMD_SPI_WRITE:
        this.execShortSpi(payload);
        break;

      case CH552_CONST.CMD_SPI_XFER: {
        const rx = this.execSpiXfer(payload);
        const out = new Uint8Array(1 + rx.length);
        out[0] = 0x00;
        out.set(rx, 1);
        this.appendInBytes(out);
        break;
      }

      case CH552_CONST.CMD_SPI_READ: {
        const n = payload[0] || 1;
        const out = new Uint8Array(1 + n);
        out.fill(0xFF, 1);
        out[0] = 0x00;
        this.appendInBytes(out);
        break;
      }

      case CH552_CONST.CMD_GPIO_WRITE:
        this.gpio[payload[0] & 3] = payload[1] ? 1 : 0;
        this.appendInBytes([0x00]);
        break;

      case CH552_CONST.CMD_GPIO_READ:
        this.appendInBytes([0x00, this.gpio[payload[0] & 3]]);
        break;

      case CH552_CONST.CMD_STREAM_WRITE: {
        const count = payload[0] | (payload[1] << 8) | (payload[2] << 16);
        const preLen = payload[3] || 0;
        const pre = payload.slice(4, 4 + preLen);
        if (count === 0) {
          this.execShortSpi(pre);
          this.appendInBytes([0x00]);
        } else {
          this.pendingOutStream = {
            type: 'STREAM_WRITE',
            pre,
            total: count,
            remaining: count,
            offset: 0,
            buffer: new Uint8Array(count)
          };
        }
        break;
      }

      case CH552_CONST.CMD_STREAM_READ: {
        const count = payload[0] | (payload[1] << 8) | (payload[2] << 16);
        const preLen = payload[3] || 0;
        const pre = payload.slice(4, 4 + preLen);
        const out = new Uint8Array(count + 1);
        let addr = 0;
        if ((pre[0] === 0x03 || pre[0] === 0x0B) && preLen >= 4) {
          addr = (pre[1] << 16) | (pre[2] << 8) | pre[3];
        } else if (pre[0] === 0x13 && preLen >= 5) {
          addr = ((pre[1] << 24) | (pre[2] << 16) | (pre[3] << 8) | pre[4]) >>> 0;
        }
        const srcLen = this.norMem.length;
        for (let i = 0; i < count; i++) {
          out[i] = this.norMem[(addr + i) % srcLen];
        }
        out[count] = 0x00; // Trailing status byte
        this.appendInBytes(out);
        break;
      }

      case CH552_CONST.CMD_NOR_ERASE: {
        const addr = payload[0] | (payload[1] << 8) | (payload[2] << 16);
        const eraseLen = payload[3] | (payload[4] << 8) | (payload[5] << 16);
        this.norMem.fill(0xFF, addr % this.norMem.length, Math.min(this.norMem.length, (addr % this.norMem.length) + eraseLen));
        const sectors = Math.floor(eraseLen / 4096);
        await this.simulateBusDelay(eraseLen, 1800);
        this.appendInBytes([0x00, sectors & 0xFF, (sectors >> 8) & 0xFF, (sectors >> 16) & 0xFF]);
        break;
      }

      case CH552_CONST.CMD_NOR_PROGRAM: {
        const addr = payload[0] | (payload[1] << 8) | (payload[2] << 16);
        const writeLen = payload[3] | (payload[4] << 8) | (payload[5] << 16);
        this.pendingOutStream = {
          type: 'NOR_PROGRAM',
          addr,
          total: writeLen,
          remaining: writeLen,
          offset: 0,
          buffer: new Uint8Array(writeLen)
        };
        break;
      }

      case CH552_CONST.CMD_NAND_SET_CFG:
        this.nandCfg.page = payload[0] | (payload[1] << 8);
        this.nandCfg.oob = payload[2] | (payload[3] << 8);
        this.nandCfg.flags = payload[4] || 0;
        this.appendInBytes([0x00]);
        break;

      case CH552_CONST.CMD_NAND_READ_PAGES: {
        const page = payload[0] | (payload[1] << 8) | (payload[2] << 16);
        const npages = payload[3] | (payload[4] << 8);
        const stride = this.nandCfg.page + this.nandCfg.oob;
        const totalBytes = npages * stride;
        const out = new Uint8Array(totalBytes + 1);
        const startOff = (page * stride) % this.nandMem.length;
        for (let i = 0; i < totalBytes; i++) {
          out[i] = this.nandMem[(startOff + i) % this.nandMem.length];
        }
        out[totalBytes] = 0x00;
        this.appendInBytes(out);
        break;
      }

      case CH552_CONST.CMD_NAND_PROGRAM_PAGES: {
        const page = payload[0] | (payload[1] << 8) | (payload[2] << 16);
        const npages = payload[3] | (payload[4] << 8);
        const stride = this.nandCfg.page + this.nandCfg.oob;
        const totalBytes = npages * stride;
        this.pendingOutStream = {
          type: 'NAND_PROGRAM',
          page,
          npages,
          stride,
          total: totalBytes,
          remaining: totalBytes,
          offset: 0,
          buffer: new Uint8Array(totalBytes)
        };
        break;
      }

      case CH552_CONST.CMD_I2C_PROBE:
        this.appendInBytes([0x00, 0b00000011]);
        break;

      case CH552_CONST.CMD_I2C_CFG:
        this.i2cCfg.dev7 = payload[0] || 0x50;
        this.i2cCfg.addrBytes = payload[1] || 1;
        this.i2cCfg.page = payload[2] || 16;
        this.i2cCfg.blkBits = payload[3] || 0;
        this.appendInBytes([0x00]);
        break;

      case CH552_CONST.CMD_I2C_READ: {
        const addr = (payload[0] | (payload[1] << 8) | (payload[2] << 16) | (payload[3] << 24)) >>> 0;
        const readLen = (payload[4] | (payload[5] << 8) | (payload[6] << 16) | (payload[7] << 24)) >>> 0;
        const out = new Uint8Array(readLen + 1);
        for (let i = 0; i < readLen; i++) {
          out[i] = this.i2cMem[(addr + i) % this.i2cMem.length];
        }
        out[readLen] = 0x00;
        this.appendInBytes(out);
        break;
      }

      case CH552_CONST.CMD_I2C_WRITE: {
        const addr = (payload[0] | (payload[1] << 8) | (payload[2] << 16) | (payload[3] << 24)) >>> 0;
        const writeLen = (payload[4] | (payload[5] << 8) | (payload[6] << 16) | (payload[7] << 24)) >>> 0;
        this.pendingOutStream = {
          type: 'I2C_WRITE',
          addr,
          total: writeLen,
          remaining: writeLen,
          offset: 0,
          buffer: new Uint8Array(writeLen)
        };
        break;
      }

      default:
        this.appendInBytes([CH552_CONST.ST_UNKNOWN]);
        break;
    }
  }

  completePendingOutStream(st) {
    if (st.type === 'NOR_PROGRAM') {
      const len = this.norMem.length;
      for (let i = 0; i < st.total; i++) {
        this.norMem[(st.addr + i) % len] &= st.buffer[i];
      }
      this.appendInBytes([0x00, st.total & 0xFF, (st.total >> 8) & 0xFF, (st.total >> 16) & 0xFF]);
    } else if (st.type === 'STREAM_WRITE') {
      let addr = 0;
      if (st.pre[0] === 0x02 && st.pre.length >= 4) {
        addr = (st.pre[1] << 16) | (st.pre[2] << 8) | st.pre[3];
      } else if (st.pre[0] === 0x12 && st.pre.length >= 5) {
        addr = ((st.pre[1] << 24) | (st.pre[2] << 16) | (st.pre[3] << 8) | st.pre[4]) >>> 0;
      }
      const len = this.norMem.length;
      for (let i = 0; i < st.total; i++) {
        this.norMem[(addr + i) % len] &= st.buffer[i];
      }
      this.appendInBytes([0x00]);
    } else if (st.type === 'NAND_PROGRAM') {
      const startOff = (st.page * st.stride) % this.nandMem.length;
      for (let i = 0; i < st.total; i++) {
        this.nandMem[(startOff + i) % this.nandMem.length] &= st.buffer[i];
      }
      this.appendInBytes([0x00, st.npages & 0xFF, (st.npages >> 8) & 0xFF, (st.npages >> 16) & 0xFF]);
    } else if (st.type === 'I2C_WRITE') {
      for (let i = 0; i < st.total; i++) {
        this.i2cMem[(st.addr + i) % this.i2cMem.length] = st.buffer[i];
      }
      this.appendInBytes([0x00, st.total & 0xFF, (st.total >> 8) & 0xFF, (st.total >> 16) & 0xFF]);
    }
  }

  execShortSpi(bytes) {
    if (!bytes || !bytes.length) return;
    const op = bytes[0];
    if (op === 0x1F && bytes.length >= 3) {
      this.nandFeatures[bytes[1]] = bytes[2];
    } else if (op === 0x01 && bytes.length >= 2) {
      this.norStatusReg1 = bytes[1];
    } else if (op === 0xC7) {
      // chip erase
      this.norMem.fill(0xFF);
      this.norBusyUntil = Date.now() + 60;
    } else if (op === 0x20 && bytes.length >= 4) {
      const addr = ((bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) % this.norMem.length;
      this.norMem.fill(0xFF, addr, addr + 4096);
      this.norBusyUntil = Date.now() + 20;
    } else if (op === 0xD8 && bytes.length >= 4) {
      const addr = (bytes[1] << 16) | (bytes[2] << 8) | bytes[3];
      if (globalThis.app && globalThis.app.currentChip.type === 'SPI_NAND') {
        const stride = this.nandCfg.page + this.nandCfg.oob;
        const start = (addr * stride) % this.nandMem.length;
        this.nandMem.fill(0xFF, start, Math.min(this.nandMem.length, start + 64 * stride));
      } else {
        const at = addr % this.norMem.length;
        this.norMem.fill(0xFF, at, Math.min(this.norMem.length, at + 65536));
        this.norBusyUntil = Date.now() + 40;
      }
    }
  }

  execSpiXfer(tx) {
    const rx = new Uint8Array(tx.length);
    rx.fill(0xFF);
    const op = tx[0];
    if (op === 0x9F) {
      if (globalThis.app && globalThis.app.currentChip.type === 'SPI_NAND') {
        if (rx.length >= 4) { rx[1] = 0xFF; rx[2] = 0xE5; rx[3] = 0x71; }
      } else {
        const j = (globalThis.app && globalThis.app.currentChip.jedec) ? globalThis.app.currentChip.jedec : 0xEF4017;
        if (rx.length >= 4) {
          rx[1] = (j >> 16) & 0xFF;
          rx[2] = (j >> 8) & 0xFF;
          rx[3] = j & 0xFF;
        }
      }
    } else if (op === 0x05) {
      const busy = Date.now() < (this.norBusyUntil || 0) ? 0x01 : 0x00;
      if (rx.length >= 2) rx[1] = (this.norStatusReg1 & 0xFE) | busy;
    } else if (op === 0x35) {
      if (rx.length >= 2) rx[1] = this.norStatusReg2;
    } else if (op === 0x15) {
      if (rx.length >= 2) rx[1] = this.norStatusReg3;
    } else if (op === 0x0F && tx.length >= 3) {
      rx[2] = this.nandFeatures[tx[1]] ?? 0x00;
    }
    return rx;
  }

  async transferIn(endpointNumber, length) {
    this.ep2Count = (this.ep2Count + Math.ceil(length / 64)) & 0xFF;
    // A bulk IN transfer polls with NAK until the device has data (it never
    // completes empty), so wait for the reply like the real endpoint does.
    for (let waited = 0; this.inStreamBuf.length === 0 && waited < 500; waited += 5) {
      await new Promise(r => setTimeout(r, 5));
    }
    const avail = this.inStreamBuf.length - this.inStreamOff;
    const take = Math.min(length, avail);
    const chunk = this.inStreamBuf.subarray(this.inStreamOff, this.inStreamOff + take);
    this.inStreamOff += take;
    if (this.inStreamOff >= this.inStreamBuf.length) {
      this.inStreamBuf = new Uint8Array(0);
      this.inStreamOff = 0;
    }
    // Simulate ~660 KiB/s USB Full-Speed IN throughput
    if (take >= 1024) {
      await this.simulateBusDelay(take, 662);
    }
    const copy = new Uint8Array(chunk);
    return { status: 'ok', data: new DataView(copy.buffer) };
  }
}
