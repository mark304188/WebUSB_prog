// CH552 USB-SPI / I2C bridge protocol constants (protocol.md v1.0)
export const CH552_CONST = {
  VID: 0x1A86,
  PID: 0x5507,
  EP_IN: 2,   // 0x82 Bulk IN (wMaxPacketSize = 64, double-buffered)
  EP_OUT: 3,  // 0x03 Bulk OUT (wMaxPacketSize = 64, double-buffered)
  EP0_DIAG_REQ: 0x42,

  // Command Opcodes
  CMD_PING:               0x01,
  CMD_GET_INFO:           0x02,
  CMD_GET_CAPS:           0x03,
  CMD_SET_SPI_CFG:        0x04,
  CMD_GET_SPI_CFG:        0x05,
  CMD_CS:                 0x08, // NO REPLY!
  CMD_SPI_WRITE:          0x10, // NO REPLY!
  CMD_SPI_XFER:           0x11,
  CMD_SPI_READ:           0x12,
  CMD_STREAM_WRITE:       0x20,
  CMD_STREAM_READ:        0x21,
  CMD_STREAM_XFER:        0x22,
  CMD_NOR_PROGRAM:        0x23,
  CMD_NOR_ERASE:          0x24,
  CMD_NAND_SET_CFG:       0x25,
  CMD_NAND_READ_PAGES:    0x26,
  CMD_NAND_PROGRAM_PAGES: 0x27,
  CMD_GPIO_WRITE:         0x30,
  CMD_GPIO_READ:          0x31,
  CMD_I2C_PROBE:          0x50,
  CMD_I2C_CFG:            0x51,
  CMD_I2C_READ:           0x52,
  CMD_I2C_WRITE:          0x53,

  // Status Codes
  ST_OK:      0x00,
  ST_ERR:     0x01,
  ST_BUSY:    0x02,
  ST_PARAM:   0x03,
  ST_LEN:     0x04,
  ST_TIMEOUT: 0x05,
  ST_UNKNOWN: 0xFF,

  // Capability Bits
  CAP_STREAM:     0x0001,
  CAP_SW_CS:      0x0002,
  CAP_DBL_BUF:    0x0004,
  CAP_SPI_XFER:   0x0008,
  CAP_SPI_CFG:    0x0010,
  CAP_GPIO:       0x0020,
  CAP_NOR_ACCEL:  0x0040,
  CAP_NAND_ACCEL: 0x0080,
  CAP_NOR_ERASE:  0x0100,
  CAP_I2C:        0x0200,
};

export const STATUS_NAMES = {
  0x00: 'ST_OK (成功)',
  0x01: 'ST_ERR (操作失败/未响应/写保护锁死)',
  0x02: 'ST_BUSY (外设忙/CS已拉低冲突)',
  0x03: 'ST_PARAM (参数不合法/未4K对齐)',
  0x04: 'ST_LEN (命令帧长度不符)',
  0x05: 'ST_TIMEOUT (流式传输超时中止)',
  0xFF: 'ST_UNKNOWN (固件不支持该命令)'
};
