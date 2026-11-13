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
│   ├── fonts/                  # Inter / JetBrains Mono（本地字体）
│   └── js/
│       ├── main.js             # 模块入口，挂载全局 app
│       ├── constants.js        # CH552 协议常量与状态码
│       ├── chips.js            # 芯片预设数据库
│       ├── mock-device.js      # 硬件仿真器（含 USB 吞吐模型）
│       ├── driver.js           # 高速 WebUSB 驱动
│       └── app/
│           ├── core.js         # 应用类、事件、日志、进度
│           ├── connection.js   # 连接模式、WebUSB、EP0 诊断
│           ├── chip.js         # 芯片选择、参数与缓冲区分配
│           ├── hex-editor.js   # 虚拟滚动 Hex 编辑器、校验和
│           ├── files.js        # 文件载入/保存、填充、Intel HEX
│           ├── operations.js   # 读/写/擦除/校验/基准测试
│           ├── status.js       # 状态寄存器、写保护、GPIO
│           └── ui.js           # 标签页、下拉菜单、芯片选择弹窗
├── tailwind.config.js
├── package.json                # 仅用于重新生成 Tailwind CSS
└── README.md
```

`index.html` 中仍使用 `onclick="app.xxx()"` 形式的事件绑定；`assets/js/main.js`
会把应用实例挂到 `globalThis.app`，因此不需要额外的事件注册代码。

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
