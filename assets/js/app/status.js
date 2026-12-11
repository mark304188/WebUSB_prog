import { ProgrammerApp } from './core.js?v=20261211e';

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
        if (requireStart && !sawBusy && elapsed > 500) {
          throw new Error(`命令未生效: 500 ms 内 WIP 未置位 (SR1=0x${rx[1].toString(16).padStart(2, '0')}, 写保护或 WREN 未生效)`);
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
        await this.driver.streamWrite([0x06], null);
        await this.driver.streamWrite([0x01, 0x00], null);
        this.log('已解除 SPI NOR 状态寄存器写保护: WREN (06h) + WRSR1 (01h 00h)');
      } else {
        await this.driver.gpioWrite(1, 0);
        this.log('I2C 24Cxx 写保护引脚 P3.4 已配置为写时自动拉低。');
      }
    } catch (err) {
      this.log(`解锁失败: ${err.message}`);
    }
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
