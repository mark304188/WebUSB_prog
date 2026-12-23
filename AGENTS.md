# AGENTS.md — 开发说明

面向维护者与自动化编码代理。用户文档见 [README.md](./README.md)。

上位机只实现协议的上位机一侧；编程器硬件与固件（含 `docs/protocol.md` 与命令行
上位机 `host/`）在 [ch552-spi](https://github.com/mark304188/ch552-spi) 仓库，
本地开发时通常检出在 `/home/aa/source/ch552_spi`（只读参考，不要修改）。

## 仓库结构

```text
.
├── index.html                  # 页面结构（仅 HTML，不含内联脚本逻辑）
├── favicon.ico                 # 32px 图标（沿用入口，兼容老浏览器）
├── assets/
│   ├── css/
│   │   ├── app.css             # 自定义样式（滚动条、Hex 单元格、ZIF 座等）
│   │   ├── fonts.css           # 本地 @font-face
│   │   ├── tailwind.css        # Tailwind CLI 预编译产物
│   │   └── tailwind.source.css # Tailwind 源入口
│   ├── data/spiflash.json      # spiflash 生成的 SPI NOR/NAND 芯片库
│   ├── fonts/                  # Inter / JetBrains Mono
│   ├── img/                    # 站点图标：icon.svg + icon-32.png + icon-180.png
│   └── js/
│       ├── main.js             # 模块入口，加载芯片库并挂载 globalThis.app
│       ├── constants.js        # CH552 协议常量与状态码
│       ├── chips.js            # 芯片数据库（内置 I2C + 动态加载 spiflash）
│       ├── i18n.js             # 中英文界面切换
│       ├── driver.js           # CH552 高速 WebUSB 驱动
│       ├── ch341-driver.js     # CH341A SPI 驱动（已停用）
│       ├── mock-device.js      # 硬件仿真器（已停用）
│       └── app/
│           ├── core.js         # ProgrammerApp 基类、事件、日志、进度
│           ├── connection.js   # 模式选择、WebUSB 连接、EP0 诊断
│           ├── chip.js         # 芯片预设、参数、缓冲区分配
│           ├── hex-editor.js   # 虚拟滚动 Hex 编辑器、校验和
│           ├── files.js        # 文件载入/保存、填充、Intel HEX
│           ├── operations.js   # 读/写/擦除/校验/基准测试
│           ├── status.js       # 状态寄存器、写保护、GPIO
│           └── ui.js           # 标签页、下拉菜单、芯片选择弹窗
├── tools/
│   ├── import_spiflash.py      # 重新生成 assets/data/spiflash.json
│   └── postbuild-css.mjs
├── tailwind.config.js
└── package.json                # 仅用于重新生成 Tailwind CSS
```

## 架构要点

- **无构建运行时**：全部为原生 ES Module，直接由浏览器加载。
- **单一应用实例**：`main.js` 把 `ProgrammerApp` 实例挂到 `globalThis.app`；
  `index.html` 统一使用 `onclick="app.xxx()"` 绑定，不额外注册事件。
- **按功能分模块**：`assets/js/app/*.js` 通过 `Object.assign(ProgrammerApp.prototype, …)`
  扩展同一个类，模块之间不直接调用彼此的函数。
- **驱动层**：`driver.js`（CH552 协议）与 `ch341-driver.js`（CH341A）实现同一组接口
  （`connectWebUSB` / `streamRead` / `streamWrite` / `spiXfer` / `setCs` / `i2cRead` 等），
  上层 `operations.js` 不区分具体驱动。

## 编码约定

- **缓存版本号**：所有相对 import 与 `index.html` 的 CSS/JS 入口都带
  `?v=YYYYMMDDx`。每次改动必须**全量一致地**更新版本号；混合版本会产生重复模块实例
  （同一文件被加载两次，`Object.assign` 落到不同的类上）。
- **UI 文案**：中文文案写入 DOM，英文翻译集中放在 `i18n.js` 的 `EN` 字典；新增文案需
  同步补英文，否则英文界面会保留中文。
- **Tailwind**：`assets/css/tailwind.css` 是预编译产物，新增/修改工具类后必须重新生成；
  自定义样式放 `assets/css/app.css`，无需编译。
- **注意预编译产物不含新类**：例如首次使用 `mt-auto` 时它不在已生成的 CSS 里，类名
  不会生效，需改用行内样式或重新构建。
- **注意样式优先级**：`.tb-btn { display: flex }` 在 `app.css` 中晚于 Tailwind 加载，
  与 `.hidden` 同权重，因此隐藏工具栏按钮要用行内 `display: none`。
- **提交**：**必须等用户明确确认（如回复「commit」）之后才能提交，禁止自动 commit**；
  改完先留在工作区供用户验证。确认后按功能分批提交，提交信息说明「改了什么 + 为什么」，
  不要混入无关格式化。
- **日志版本号**：`assets/js/app/core.js` 的 `APP_VERSION` 会作为控制台第一行输出
  （当前 `1.7`），复制/导出日志时一并带出。每次发布或用户可见的行为变更后递增它。

## 本地开发

ES Module 不能通过 `file://` 打开，需要本地静态服务器：

```bash
npx --yes serve .
# 或
python3 -m http.server 8080
```

WebUSB 只在安全上下文可用：`localhost` 与 HTTPS 均满足，局域网 IP 的 http 不行。

## 构建 Tailwind

```bash
npm install
npm run build:css     # 生成 assets/css/tailwind.css
npm run watch:css     # 开发时监听
```

## 芯片数据库

`assets/data/spiflash.json` 由 [spiflash](https://github.com/mithro/spiflash)
（Apache-2.0）生成，包含 1300+ SPI NOR/NAND 型号及别名。SPI 预设不再内置，
`chips.js` 只保留 spiflash 未覆盖的 I2C 24Cxx 预设。数据库通过相对路径在启动时加载，
加载失败时仅 I2C 预设可用。

重新生成（需要本地 spiflash 源码）：

```bash
PYTHONPATH=/path/to/spiflash/src python3 tools/import_spiflash.py assets/data/spiflash.json
```

## 部署

Cloudflare Pages：

1. 将仓库连接到 Cloudflare Pages。
2. Framework preset：**None**。
3. Build command：**留空**（CSS 已预编译）。
4. Build output directory：`/`。

## 已停用的模式

CH341A、serprog 与硬件仿真器均已停用，代码和标记保留以便恢复：

- **CH341A / serprog**：取消 `index.html` 中两个模式按钮的注释，恢复
  `assets/js/app/connection.js` 中标记为 `CH341A / serprog (disabled)` 的代码块与
  `CH341Driver` 导入；`MODE_META`、`DISABLED_MODES` 需同步调整。
- **硬件仿真器**：取消 `index.html` 中 `modeOptionMock` 按钮的注释，恢复
  `connection.js` 的 `mock` 模式条目、`driver.js` 的 `connectMock()` 与
  `HighSpeedMockCH552Device` 导入。
- 编程器模式选择下拉框本身带 `hidden` 属性（只剩 CH552），恢复多模式时需一并去掉。

## 实现备注

- **NOR 忙等待**：`status.js` 的 `pollNorWip()` 按时间等待（30 s）并在超时抛错。
  WCH 官方 demo 的 `CH34xFlash_Wait()` 是无上限死等；提前返回会让后续擦除/写入命令
  被仍在忙的闪存忽略。
- **写保护**：擦除/写入前必须确认 SR1 的保护位（bit5..2）为 0。保护位非零时芯片会
  忽略所有编程/擦除命令，WIP 根本不置位——表现为「擦除成功但内容非 FF」或加速命令
  `ST_ERR 完成 0 字节`。`ensureNorWritable()` 会先 `WREN + WRSR1=0x00` 再回读确认，
  清不掉就中止并提示 WP#/SRP/OTP 三种可能。
- **加速写入的帧与数据**：命令帧按参考上位机的方式作为独立短包（8 B）发送，数据随后
  分块跟上；帧发出后可（可选）用 EP0 的 `lastCmd` 确认固件已派发。固件
  `stream_wait_frame()` 只等 65536 次自旋（≈100–130 ms），因此**任何一次数据断供都会让
  整个 burst 被放弃**，随后残留数据会被当命令解析（`ST_LEN`/`ST_ERR` 的假状态）。
- **擦除命令**：SPI NOR 的所有擦除都用 **Chip Erase（`C7h`，WREN + `C7h`）**，一条命令
  擦整片（`chipEraseGeneric()`，8 MiB ≈ 43 s）；不要用「扩大范围逐块擦」来实现全盘擦除。
  仅在 `C7h` 不被接受时才回退 `D8h` 64 KiB 块擦除 + 首尾 `20h` 扇区，再回退固件扇区
  擦除（`CMD_NOR_ERASE` 写死 4 KiB 扇区，2048 次 ≈ 2 min），最后纯逐扇区。长擦除用
  `waitNorEraseDone()` 的几何退避轮询。NAND 没有整片命令，仍按块 `D8h` 逐块擦。
- **NOR 加速写入：分块与节流**：每 4 KiB 一条 `CMD_NOR_PROGRAM`，数据默认 4 KiB 一块；
  芯片一旦出现页级拒收（`ST_ERR` 且 `done = N x 256`），本次写入余下部分改为**每页
  256 B 一次投递**（~1.2 ms/页）。依据：4 KiB 块时实测 0.53 ms/页，GD25LQ64 每几页
  就被拒；同 App 改成 1.37 ms/页后 8 MiB 零拒收；ufprog/pyusb 的 0.85–1.35 ms/页也
  从不被拒。**页间隔是唯一变量**，与芯片型号无关，不要写型号表。
- **必须拿到加速命令的真回复**：固件 `reply_begin() -> usb_in_arm()` 会丢弃尚未发出的
  回复，所以要在发数据**之前**挂好 4 字节 IN 读，否则拒收后读到的是残留数据包被当命令
  产生的 1 字节 `ST_LEN`，`done` 就没了。拒收后续写前必须 `resyncLink()`（drain +
  PING 重试）清掉陈旧回复，否则下一条命令继续误判。
- **禁止 `selectAlternateInterface`**：对已选中的 setting 发 `SET_INTERFACE` 会让 Chrome
  丢掉接口选择，之后所有 bulk 传输报 “not part of a claimed and selected alternate
  interface”，只能拔插。需要复位管道时只用 `clearHalt()`。
- **擦除**：整片/范围擦除以 64 KiB 块（`D8h`）为主、首尾 4 KiB 扇区补齐，失败回退固件
  扇区擦除（`CMD_NOR_ERASE`）再回退纯逐扇区；每 256 KiB 做首尾回读校验。
  `pollNorWip(requireStart)` 会真的等 WIP 置位，否则被忽略的擦除会被当成成功。
- **加速命令的 24 位上限**：地址与长度都是 24 位，镜像 > 16 MiB 或需要 4 字节寻址时
  必须走通用路径。
- **校验是只读操作**：`verifyChip()` 只报告差异并定位首处差异，不修改芯片内容。
- **手机版布局**：≤767px 由 `app.css` 的移动端媒体查询与 `ui.js` 的
  `setupMobileLayout()` 接管：顶栏按钮单行横滑、侧栏「芯片信息」与 ZIF 折叠为手风琴
  （点击标题切换）、快捷操作栏自动换行、进度条/速度栏 `position: fixed` 固定在视口
  底部（`workspaceOuter` 预留底部内边距）。桌面端忽略这些规则。
- **虚拟滚动**：`hex-editor.js` 把逻辑高度压缩到 30,000,000 px 以内（Chrome 元素高度
  上限约 33.5M），用 `hexScrollScale` 反算行号；渲染块需钳制在占位高度内，否则滚动
  高度会在每次重绘时增长。
- **缓冲区**：`chip.js` 的 `MAX_BUFFER_BYTES = 1 GiB`；分配失败会记录日志并保留原
  缓冲区。NAND 物理排列若超过上限会被截断并提示。
- **CRC32**：状态栏只算前 16 MB（带 `*`），完整统计走 `calcFullChecksums()`（分块
  CRC32 + 非 0xFF 统计 + SHA-1）。
- **CH341A 传输**（停用前实现）：首次链路异常降速到 400 kHz，失败后发送与在途 IN
  请求等量的哑包完成残留请求，再用 JEDEC ID 探测对齐；`recoverLink()` 不关闭设备
  会话，避免丢失接口 claim。
