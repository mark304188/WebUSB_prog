import { ProgrammerApp } from './core.js?v=20261213e';

// Status registers, write protection and GPIO helpers.
Object.assign(ProgrammerApp.prototype, {
  async pollNorWip(timeoutMs = 30000, opts = {}) {
    // The vendor demo (CH34xFlash_Wait) waits for WIP without any iteration
    // limit. Silently giving up while the chip is still busy makes the next
    // erase/program command be ignored by the flash, so use a real timeout
    // and report it.
    //
    // opts.requireStart: the operation must have been accepted at all - a
    // command the chip ignored (WP# low, protected block, WREN not latched)
    // simply never raises WIP, and waiting for it to fall would return
    // instantly and report success for work that never happened.
    const requireStart = opts.requireStart === true;
    const t0 = performance.now();
    let sawBusy = false;
    for (;;) {
      await this.driver.setCs(0);
      const rx = await this.driver.spiXfer([0x05, 0x00]);
      await this.driver.setCs(1);
      const elapsed = performance.now() - t0;
      if ((rx[1] & 0x01) === 0) {
        if (requireStart && !sawBusy) {
          // Never seen it busy yet: keep looking, because a command the chip
          // ignored also reads WIP=0 - right away.
          if (elapsed > 500) {
            throw new Error(`命令未生效: 500 ms 内 WIP 未置位 (SR1=0x${rx[1].toString(16).padStart(2, '0')}, 写保护或 WREN 未生效)`);
          }
          await new Promise(r => setTimeout(r, 20));
          continue;
        }
        return;
      }
      sawBusy = true;
      if (elapsed > timeoutMs) {
        throw new Error(`等待 NOR 操作完成超时 (${timeoutMs} ms, SR1=0x${rx[1].toString(16)})`);
      }
    }
  },

  async pollNandOip() {
    for (let i = 0; i < 120; i++) {
      await this.driver.setCs(0);
      const rx = await this.driver.spiXfer([0x0F, 0xC0, 0x00]);
      await this.driver.setCs(1);
      if ((rx[2] & 0x01) === 0) {
        if (rx[2] & 0x0C) throw new Error(`NAND 块操作失败 E_FAIL/P_FAIL (C0h=0x${rx[2].toString(16)})`);
        return;
      }
    }
  },

  async unlockChipProtection() {
    if (!(await this.ensureConnected())) return;
    try {
      if (this.currentChip.type === 'SPI_NAND') {
        await this.driver.streamWrite([0x1F, 0xA0, 0x00], null);
        this.log('已解除 SPI NAND 全片块保护锁: SET FEATURE (1Fh A0h 00h) -> BP2:0=000');
      } else if (this.currentChip.type === 'SPI_NOR') {
        await this.ensureNorWritable('解除写保护', { force: true });
      } else {
        await this.driver.gpioWrite(1, 0);
        this.log('I2C 24Cxx 写保护引脚 P3.4 已配置为写时自动拉低。');
      }
    } catch (err) {
      this.log(`解锁失败: ${err.message}`);
    }
  },

  async readNorSr1() {
    await this.driver.setCs(0);
    const rx = await this.driver.spiXfer([0x05, 0x00]);
    await this.driver.setCs(1);
    return rx[1];
  },

  describeNorSr1(sr) {
    const flags = [];
    if (sr & 0x01) flags.push('WIP=1 (忙)');
    if (sr & 0x02) flags.push('WEL=1');
    if (sr & 0x80) flags.push('SRP0=1');
    if (sr & 0x20) flags.push('S5=1 (TB/CMP/SRP1)');
    const bp = (sr >> 2) & 0x07;
    if (bp) flags.push(`BP=${bp.toString(2).padStart(3, '0')}`);
    return `SR1=0x${sr.toString(16).padStart(2, '0').toUpperCase()}${flags.length ? ` (${flags.join(', ')})` : ''}`;
  },

  /**
   * A status register with block-protection bits set makes the chip ignore
   * every program and erase command: WIP never rises, so the firmware
   * reports the sector as "never started" and the host would see a burst
   * that made no progress.  Clear it before writing and verify that the
   * write-protect field really reads back zero.
   */
  async ensureNorWritable(label, opts = {}) {
    let sr = await this.readNorSr1();
    // Bits 5..2 carry the protection field (BP2:0 plus TB/SRP1 or BP3).
    const locked = (sr & 0x3C) !== 0;
    if (!locked && !opts.force) {
      this.log(`${label}前状态: ${this.describeNorSr1(sr)}`);
      return sr;
    }
    this.log(`${label}前检测到写保护: ${this.describeNorSr1(sr)}，正在解除 (WREN + WRSR1=0x00)...`);
    await this.driver.streamWrite([0x06], null);
    await this.driver.streamWrite([0x01, 0x00], null);
    await new Promise(r => setTimeout(r, 10)); // tW of the status write
    sr = await this.readNorSr1();
    if ((sr & 0x3C) !== 0) {
      let wp = 'N/A';
      try { wp = (await this.driver.gpioRead(0)) ? '高 (可写)' : '低 (写保护锁死)'; } catch (e) {}
      throw new Error(`写保护无法解除: ${this.describeNorSr1(sr)}, /WP(P3.2)=${wp}。` +
        '可能原因: WP# 被拉低、状态寄存器被 SRP 硬件锁定，或块保护位被 OTP 一次性锁定。');
    }
    this.log(`写保护已解除: ${this.describeNorSr1(sr)}`);
    return sr;
  },

  async toggleNandInternalEcc(enable) {
    if (!(await this.ensureConnected())) return;
    const val = enable ? 0x10 : 0x00;
    await this.driver.streamWrite([0x1F, 0xB0, val], null);
    this.log(`已设置 SPI NAND 特征寄存器 B0h = 0x${val.toString(16).padStart(2, '0')} (片上 ECC=${enable ? '开启' : '关闭'})`);
  },

  async readStatusRegisters() {
    if (!(await this.ensureConnected())) return;
    try {
      if (this.currentChip.type === 'SPI_NAND') {
        const regs = [0xA0, 0xB0, 0xC0];
        const out = {};
        for (const r of regs) {
          await this.driver.setCs(0);
          const rx = await this.driver.spiXfer([0x0F, r, 0x00]);
          await this.driver.setCs(1);
          out[r] = rx[2];
        }
        this.log(`SPI NAND 特征寄存器 (0Fh): BlockLock(A0h)=0x${out[0xA0].toString(16).padStart(2,'0')}, Feature(B0h)=0x${out[0xB0].toString(16).padStart(2,'0')}, Status(C0h)=0x${out[0xC0].toString(16).padStart(2,'0')}`);
      } else {
        const cmds = [[0x05, 'SR1'], [0x35, 'SR2'], [0x15, 'SR3']];
        const parts = [];
        for (const [op, name] of cmds) {
          await this.driver.setCs(0);
          const rx = await this.driver.spiXfer([op, 0x00]);
          await this.driver.setCs(1);
          parts.push(`${name}(0x${op.toString(16)})=0x${rx[1].toString(16).padStart(2,'0')}`);
        }
        this.log(`SPI NOR 状态寄存器: ${parts.join(' | ')}`);
      }
    } catch (err) {
      this.log(`读取状态寄存器失败: ${err.message}`);
    }
  },

  async setGpioPin(pin, level) {
    if (!(await this.ensureConnected())) return;
    await this.driver.gpioWrite(pin, level);
    this.log(`CMD_GPIO_WRITE (0x30): Pin ${pin} (${pin === 0 ? 'P3.2 /WP' : 'P3.4 /HOLD'}) = ${level}`);
  },

  async readGpioPin(pin) {
    if (!(await this.ensureConnected())) return;
    const lv = await this.driver.gpioRead(pin);
    this.log(`CMD_GPIO_READ (0x31): Pin ${pin} (${pin === 0 ? 'P3.2 /WP' : 'P3.4 /HOLD'}) 当前输入电平 = ${lv}`);
  }
});
