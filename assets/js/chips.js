// Built-in chip presets: I2C 24Cxx / SPI NOR 25-series / SPI NAND
export const CHIP_DATABASE = [
  // I2C 24Cxx EEPROM Series
  { name: '24C01 [3.3V]', type: 'I2C', vendor: 'GENERIC', size: 128, page: 8, addrBytes: 1, blkBits: 0 },
  { name: '24C02 [3.3V]', type: 'I2C', vendor: 'GENERIC', size: 256, page: 8, addrBytes: 1, blkBits: 0 },
  { name: '24C04 [3.3V]', type: 'I2C', vendor: 'GENERIC', size: 512, page: 16, addrBytes: 1, blkBits: 1 },
  { name: '24C08 [3.3V]', type: 'I2C', vendor: 'GENERIC', size: 1024, page: 16, addrBytes: 1, blkBits: 2 },
  { name: '24C16 [3.3V]', type: 'I2C', vendor: 'GENERIC', size: 2048, page: 16, addrBytes: 1, blkBits: 3 },
  { name: '24C32 [3.3V]', type: 'I2C', vendor: 'ATMEL / ST', size: 4096, page: 32, addrBytes: 2, blkBits: 0 },
  { name: '24C64 [3.3V]', type: 'I2C', vendor: 'ATMEL / ST', size: 8192, page: 32, addrBytes: 2, blkBits: 0 },
  { name: '24C128 [3.3V]', type: 'I2C', vendor: 'MICROCHIP', size: 16384, page: 64, addrBytes: 2, blkBits: 0 },
  { name: '24C256 [3.3V]', type: 'I2C', vendor: 'MICROCHIP', size: 32768, page: 64, addrBytes: 2, blkBits: 0 },
  { name: '24C512 [3.3V]', type: 'I2C', vendor: 'MICROCHIP', size: 65536, page: 128, addrBytes: 2, blkBits: 0 },
  { name: '24C1024 [3.3V]', type: 'I2C', vendor: 'ATMEL', size: 131072, page: 256, addrBytes: 2, blkBits: 1 },

  // SPI NOR Flash (25 Series)
  { name: 'W25Q16JV [3.3V]', type: 'SPI_NOR', vendor: 'WINBOND', jedec: 0xEF4015, size: 2097152, page: 256, erase: 4096 },
  { name: 'W25Q32JV [3.3V]', type: 'SPI_NOR', vendor: 'WINBOND', jedec: 0xEF4016, size: 4194304, page: 256, erase: 4096 },
  { name: 'W25Q64JV [3.3V]', type: 'SPI_NOR', vendor: 'WINBOND', jedec: 0xEF4017, size: 8388608, page: 256, erase: 4096 },
  { name: 'W25Q128JV [3.3V]', type: 'SPI_NOR', vendor: 'WINBOND', jedec: 0xEF4018, size: 16777216, page: 256, erase: 4096 },
  { name: 'W25Q256JV [3.3V]', type: 'SPI_NOR', vendor: 'WINBOND', jedec: 0xEF4019, size: 33554432, page: 256, erase: 4096, addr4B: true },
  { name: 'GD25Q32C [3.3V]', type: 'SPI_NOR', vendor: 'GIGADEVICE', jedec: 0xC84016, size: 4194304, page: 256, erase: 4096 },
  { name: 'GD25Q64C [3.3V]', type: 'SPI_NOR', vendor: 'GIGADEVICE', jedec: 0xC84017, size: 8388608, page: 256, erase: 4096 },
  { name: 'GD25Q128C [3.3V]', type: 'SPI_NOR', vendor: 'GIGADEVICE', jedec: 0xC84018, size: 16777216, page: 256, erase: 4096 },
  { name: 'MX25L6406E [3.3V]', type: 'SPI_NOR', vendor: 'MACRONIX', jedec: 0xC22017, size: 8388608, page: 256, erase: 4096 },
  { name: 'EN25Q64 [3.3V]', type: 'SPI_NOR', vendor: 'EON', jedec: 0x1C3017, size: 8388608, page: 256, erase: 4096 },

  // SPI NAND Flash
  { name: 'DS35M1GA [3.3V]', type: 'SPI_NAND', vendor: 'DOSILICON', jedec: 0xE571, size: 134217728, page: 2048, oob: 64, erase: 131072 },
  { name: 'W25N01GV [3.3V]', type: 'SPI_NAND', vendor: 'WINBOND', jedec: 0xEFAA21, size: 134217728, page: 2048, oob: 64, erase: 131072 },
  { name: 'GD5F1GQ4UB [3.3V]', type: 'SPI_NAND', vendor: 'GIGADEVICE', jedec: 0xC8D1, size: 134217728, page: 2048, oob: 64, erase: 131072 },
  { name: 'F50L1G41LB [3.3V]', type: 'SPI_NAND', vendor: 'ESMT', jedec: 0xC8017F, size: 134217728, page: 2048, oob: 64, erase: 131072 },
  { name: 'DS35M1GA-FastSim [4MB]', type: 'SPI_NAND', vendor: 'DOSILICON-SIM', jedec: 0xE571, size: 4194304, page: 2048, oob: 64, erase: 131072 },
];
