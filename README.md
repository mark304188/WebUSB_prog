# 网页烧录器

基于 WebUSB 的纯静态网页烧录器，支持 **SPI NOR / SPI NAND / I2C 24Cxx**。
无需安装、无需后端，直接用 Chrome / Edge 打开即可烧录，所有资源使用相对路径，
可部署到 Cloudflare Pages 或任意静态托管。

本页面只实现上位机部分，对应的编程器硬件与固件是
**[ch552-spi](https://github.com/mark304188/ch552-spi)**（CH552 USB-SPI 桥，
含固件源码、协议文档与命令行上位机）。

![界面预览](./docs/cover.png)

## 功能

- **免驱 WebUSB**：浏览器直接访问 CH552 编程器，无需安装上位机
- **三类器件**：SPI NOR、SPI NAND（含 OOB）、I2C 24Cxx EEPROM
- **完整操作**：读取、写入、擦除、校验、查空、全片校验和
- **芯片数据库**：1300+ SPI 型号（spiflash 生成），支持型号别名搜索
- **十六进制编辑器**：虚拟滚动、差异高亮、地址跳转、内容搜索
- **SPI NAND OOB**：片上 ECC / 独立 OOB 编辑 / 物理页排列三种模式
- **诊断工具**：USB 抓包与 EP0 寄存器快照（CH552）
- **中英文界面**：首次打开跟随系统语言，手动选择后记住偏好
- **大缓冲区**：最高 1 GiB，可编辑并滚动到最后一个字节

## 硬件要求

| 项目 | 要求 |
|---|---|
| 编程器 | [ch552-spi](https://github.com/mark304188/ch552-spi) 的 CH552 USB-SPI 桥，VID `0x1A86` / PID `0x5507` |
| 桥固件 | 协议 v1，固件 **v1.7**（当前测试版本）；缺少加速能力位时自动回退通用路径 |
| 目标器件 | SPI NOR / SPI NAND / I2C 24Cxx |
| 浏览器 | Chrome / Edge（支持 WebUSB） |
| 运行环境 | HTTPS 或 `localhost`（WebUSB 安全上下文要求） |

编程器的硬件设计、固件源码、协议说明（`docs/protocol.md`）与命令行上位机都在
[ch552-spi](https://github.com/mark304188/ch552-spi) 仓库；本页面按该协议实现，
不包含固件。

> CH341A、serprog 与内置硬件仿真器已停用，相关入口和驱动代码保留在仓库中。

## 使用

1. 用 Chrome / Edge 打开页面（部署后的 HTTPS 地址或本地服务器）
2. 在「设备连接」中点击「连接设备」，选择 CH552 编程器
3. 在「芯片信息」中选择型号，或手动填写容量、页大小、擦除块
4. 使用工具栏完成 读取 / 写入 / 擦除 / 校验 / 查空

### SPI NAND OOB

| 模式 | 说明 |
|---|---|
| On-die ECC 生成（默认） | 只编辑主数据，OOB/ECC 由芯片自动生成 |
| 独立 OOB 编辑/写入 | 主数据与 OOB 分开编辑，写入时按页拼接并校验 |
| 主存储器物理排列 | 主缓冲区按「主区 + OOB」的物理页顺序排列 |

### I2C 24Cxx

A2/A1/A0 地址脚固定接地，器件地址恒为 `0x50`；型号需手动选择，地址字节与块地址位
随型号预设自动设置。不支持总线扫描或自动识别型号。

### 缓冲区与校验和

缓冲区上限 **1 GiB**，分配 1 GB 约需 1.1 GB 内存，建议在桌面浏览器使用。
状态栏 CRC32 仅覆盖前 16 MB（数值后带 `*`）；点击「计算全片校验和」可对完整缓冲区
计算 CRC32、非 0xFF 占用率与 SHA-1。

## 部署

纯静态站点：Framework preset 选 **None**，Build command 留空，输出目录填 `/`。
Cloudflare Pages 默认提供 HTTPS，满足 WebUSB 的安全上下文要求。

## 开发

目录结构、构建方式、芯片库再生成、部署细节与代码约定见 [AGENTS.md](./AGENTS.md)。

## 致谢

本项目的 SPI NOR / SPI NAND 器件库来自
[spiflash](https://github.com/mithro/spiflash)（Apache-2.0）。spiflash 把多个上游
项目的器件表合并为一套统一数据库，包括 flashrom、flashprog、Linux 内核、U-Boot、
Dediprog、Rockchip、MediaTek、OpenOCD、openFPGALoader、IMSProg、QEMU 与 Zephyr。
本项目通过 `tools/import_spiflash.py` 导出其中的 JEDEC ID、容量、擦除几何与特性等
静态元数据，生成 `assets/data/spiflash.json`，不包含上游源代码。

CH341A 的 SPI 时序参考了 flashrom 与 WCH 官方示例，界面交互参考了 AsProgrammer。
界面字体使用 Inter 与 JetBrains Mono，均为本地打包。

## 许可证

[GNU Affero General Public License v3.0](./LICENSE)
