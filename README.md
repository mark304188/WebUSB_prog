# CH552 WebUSB 烧录器上位机

纯静态的 CH552 WebUSB 编程器页面，支持 SPI NOR、SPI NAND 与 I2C 24Cxx。
所有资源均使用相对路径，不包含任何写死的主机地址，可直接部署到 Cloudflare Pages
或任意静态托管服务。

## 目录结构

```text
.
├── index.html                  # 页面结构（只保留 HTML）
├── assets/
│   ├── css/
│   │   ├── app.css             # 自定义样式（滚动条、Hex 单元格、ZIF 座等）
│   │   ├── fonts.css           # 本地 @font-face
│   │   ├── tailwind.css        # Tailwind CLI 预编译产物
│   │   └── tailwind.source.css # Tailwind 源入口
│   ├── data/
│   │   └── spiflash.json       # 由 spiflash 生成的 SPI NOR/NAND 芯片库
│   ├── fonts/                  # Inter / JetBrains Mono（本地字体）
│   └── js/
│       ├── main.js             # 模块入口，挂载全局 app
│       ├── constants.js        # CH552 协议常量与状态码
│       ├── chips.js            # 芯片预设数据库
│       ├── i18n.js             # 中英文界面切换
│       ├── mock-device.js      # 硬件仿真器（含 USB 吞吐模型）
│       ├── driver.js           # CH552 高速 WebUSB 驱动
│       ├── ch341-driver.js     # CH341A SPI WebUSB 驱动
│       └── app/
│           ├── core.js         # 应用类、事件、日志、进度
│           ├── connection.js   # 连接模式、WebUSB、EP0 诊断
│           ├── chip.js         # 芯片选择、参数与缓冲区分配
│           ├── hex-editor.js   # 虚拟滚动 Hex 编辑器、校验和
│           ├── files.js        # 文件载入/保存、填充、Intel HEX
│           ├── operations.js   # 读/写/擦除/校验/基准测试
│           ├── status.js       # 状态寄存器、写保护、GPIO
│           └── ui.js           # 标签页、下拉菜单、芯片选择弹窗
├── tools/
│   ├── import_spiflash.py      # 重新生成 assets/data/spiflash.json
│   └── postbuild-css.mjs
├── tailwind.config.js
├── package.json                # 仅用于重新生成 Tailwind CSS
└── README.md
```

`index.html` 中仍使用 `onclick="app.xxx()"` 形式的事件绑定；`assets/js/main.js`
会把应用实例挂到 `globalThis.app`，因此不需要额外的事件注册代码。

USB 调试选项（USB 抓包、EP0 诊断、抓包策略、指令块粒度 / URB 并发队列）默认隐藏，
可在左侧「设备连接」面板中勾选「显示 USB 调试选项」开启。传输参数默认使用
256 KiB 指令块和 8x URB 流水线。NAND OOB 标签页只在当前芯片为 SPI NAND 时显示。

编程器模式使用折叠菜单选择：CH552 使用 CH552 协议；CH341A 使用 WebUSB 访问
`1A86:5512`，参考 flashrom 的 ch341a_spi.c 实现了 SPI 流协议、CS 控制、NOR/NAND
读写擦除与忙等待；serprog 仍只保留菜单接口。另有硬件仿真器用于无硬件测试。

CH341A 模式当前只实现 SPI。I2C、GPIO 和 EP0 厂商诊断在 CH341A 模式下不可用。
连接 CH341A 前需要让浏览器能够访问该 USB 设备（Windows 通常需要 WinUSB/libusb
驱动；Linux 下需解除系统 ch341 驱动占用）。

SPI 时钟固定为自动 `div=2 (12 MHz) / Mode 0`；NOR 4 字节地址、NAND OOB 大小与
Fast Read Cache 也由芯片预设自动推导，无需手动配置。

界面支持中英文切换滑块，首次打开跟随系统语言；手动选择后会记住偏好，
之后系统语言变化不再覆盖手动选择。日志控制台保留技术日志原文。

SPI NAND 支持三种 OOB 处理方式：

- **On-die ECC 生成（默认）**：只编辑主数据，OOB/ECC 由芯片自动生成，OOB 标签隐藏。
- **独立 OOB 编辑/写入**：主数据与 OOB 分开编辑，写入时按页拼接，并校验 OOB。
- **主存储器物理排列**：主缓冲区按“主区 + OOB”的物理页顺序排列，OOB 直接在主区编辑。

## 芯片数据库

`assets/data/spiflash.json` 由 spiflash 项目（Apache-2.0）生成，包含 1300 多个 SPI NOR / NAND 型号，并保留型号别名用于搜索。
SPI 型号不再保留旧的内置副本；内置列表只保留 spiflash 未覆盖的 I2C 24Cxx。页面启动时通过相对路径加载数据库；如果加载失败，仅 I2C 预设可用。

重新生成（需要本地 spiflash 源码）：

```bash
PYTHONPATH=/path/to/spiflash/src python3 tools/import_spiflash.py assets/data/spiflash.json
```

## 部署到 Cloudflare Pages

1. 将整个目录提交到 Git 仓库（GitHub / GitLab 等）。
2. 在 Cloudflare Pages 中新建项目并连接该仓库。
3. Framework preset 选择 **None**。
4. **Build command 留空**（页面已包含编译好的 CSS，无需构建）。
5. **Build output directory** 填 `/`。
6. 保存并部署。

WebUSB 仅在安全上下文（HTTPS）中可用，Cloudflare Pages 默认提供 HTTPS。
浏览器建议使用 Chrome / Edge；Firefox、Safari 暂不支持 WebUSB。

## 本地预览

ES Module 不能直接通过 `file://` 打开，需要启动一个本地静态服务器：

```bash
npx --yes serve .
# 或者
python3 -m http.server 8080
```

然后访问本地服务器输出的地址即可。

## 修改样式

Tailwind 工具类已经预编译进 `assets/css/tailwind.css`。如果修改了
`index.html` 或 `assets/js` 中的 Tailwind 类名，需要重新生成：

```bash
npm install
npm run build:css     # 生成 assets/css/tailwind.css
npm run watch:css     # 开发时监听
```

自定义样式请改 `assets/css/app.css`，无需重新编译。
