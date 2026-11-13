const EN = {
  "0 (无块位)": "0 (no block bits)",
  "0 (空闲)": "0 (Idle)",
  "0x00 (全零)": "0x00 (All zero)",
  "0xFF (空片态)": "0xFF (Erased)",
  "128 KiB (大块突发)": "128 KiB (Large burst)",
  "1x 串行模式": "1x serial",
  "256 KiB (默认最快)": "256 KiB (Fastest default)",
  "2x 双缓冲队列": "2x double-buffered",
  "40-Bit 芯片唯一 ID (UID)": "40-bit Chip UID",
  "4x 并发预挂起": "4x queued URBs",
  "64 KiB (标准高速)": "64 KiB (Standard high speed)",
  "64B/页": "64 B/page",
  "8x 深度流水线 (默认最快)": "8x deep pipeline (Fastest default)",
  "CAPS: 等待连接...": "CAPS: waiting for connection...",
  "CAPS: 未连接": "CAPS: not connected",
  "CH552 WebUSB 烧录器上位机 - 满速流水线优化版 (SPI NOR / SPI NAND / I2C 24Cxx)":
    "CH552 WebUSB Programmer - Full-Speed Pipeline (SPI NOR / SPI NAND / I2C 24Cxx)",
  "EP0 厂商状态查询与寄存器快照 (bRequest = 0x42, wLength = 64)":
    "EP0 vendor status & register snapshot (bRequest = 0x42, wLength = 64)",
  "EP0 固件诊断 (0x42)": "EP0 Firmware Diagnostics (0x42)",
  "EP0 诊断": "EP0 Diagnostics",
  "GPIO 引脚直接驱动 (0x30/0x31)": "Direct GPIO control (0x30/0x31)",
  "I2C 总线地址扫描 (0x50~0x57)": "I2C bus scan (0x50–0x57)",
  "I2C 高级选项 (CMD_I2C_CFG 0x51)": "I2C options (CMD_I2C_CFG 0x51)",
  "NAND OOB 处理": "NAND OOB Handling",
  "NAND OOB 备用区": "NAND OOB Spare Area",
  "NAND 读:": "NAND Read:",
  "NOR 读:": "NOR Read:",
  "On-die ECC 生成（默认）": "On-die ECC generation (default)",
  "TEXTOOL 8-Pin 锁紧座引脚映射": "TEXTOOL 8-pin ZIF pinout",
  "URB 并发队列": "URB queue depth",
  "USB 协议抓包与 URB 剖析": "USB Packet Capture & URB Analysis",
  "USB 调试选项": "USB Debug Options",
  "[流水线说明] 已启用大块单次提交 (`device.transferIn/Out(ep, 65536)`) + `Promise.all` 多 URB 并发预挂起队列，彻底消除 1ms USB 全速帧间隙。":
    "[Pipeline] Large single transfers plus a Promise.all URB queue eliminate 1 ms USB frame gaps.",
  "| 写:": "| Write:",
  "一键解除全片写保护 (Unprotect)": "Remove all write protection (Unprotect)",
  "一键运行 URB 吞吐基准测试": "Run URB throughput benchmark",
  "不依赖 Bulk 端点即可读取固件主循环 Tick、双缓冲状态与出厂 40 位唯一芯片 ID (0x3FFA~0x3FFF)":
    "Read main-loop tick, double-buffer state and the factory 40-bit chip UID without using Bulk endpoints (0x3FFA–0x3FFF)",
  "主存储器 (": "Main Memory (",
  "主存储器物理排列（含 OOB）": "Main buffer, physical layout (with OOB)",
  "主循环阶段 / 最近命令": "Main loop stage / Last command",
  "仅命令头 (零GC阻塞)": "Command headers only (zero-GC)",
  "位容量:": "Bit capacity:",
  "低(0)": "Low (0)",
  "保存": "Save",
  "保护/寄存器": "Protect/Registers",
  "停止": "Stop",
  "全部类型": "All types",
  "关闭": "Close",
  "关闭抓包": "Capture off",
  "写入": "Write",
  "写入前自动擦除 (NOR / NAND)": "Auto-erase before write (NOR / NAND)",
  "写入后自动满速校验 (Verify)": "Auto-verify after write",
  "写入自动流程配置": "Write flow options",
  "分页大小:": "Page size:",
  "占用:": "Usage:",
  "厂商:": "Vendor:",
  "原生上位机硬件极限参考 (protocol.md 第 7 节):":
    "Native host hardware limits (protocol.md §7):",
  "启用固件硬件加速 (0x23/0x24/0x27)": "Enable firmware hardware acceleration (0x23/0x24/0x27)",
  "器件地址 (dev7):": "Device address (dev7):",
  "固件版本 (Major.Minor)": "Firmware version (Major.Minor)",
  "地址:": "Address:",
  "地址字节 (addr_bytes)": "Address bytes (addr_bytes)",
  "地址脚电平:": "Address pin levels:",
  "均值: 0.0": "Avg: 0.0",
  "块地址位 (blk_bits)": "Block address bits (blk_bits)",
  "复制日志": "Copy log",
  "字节": "bytes",
  "完整帧抓包 (调试用)": "Full frame capture (debug)",
  "就绪 (Idle)": "Ready (Idle)",
  "打开": "Open",
  "抓包策略": "Capture mode",
  "指令块粒度": "Chunk size",
  "操作前先低速握手再切 12MHz": "Low-speed handshake before switching to 12 MHz",
  "擦除": "Erase",
  "擦除扇区/块:": "Erase sector/block:",
  "显示 USB 调试选项": "Show USB debug options",
  "未连接设备": "Not connected",
  "查找": "Find",
  "查找型号...": "Find part...",
  "查空": "Blank check",
  "校验": "Verify",
  "校验和统计": "Checksums",
  "检测芯片": "Detect chip",
  "清空": "Clear",
  "清空 / 填充缓冲区": "Clear / Fill Buffer",
  "清空日志": "Clear log",
  "清空记录": "Clear records",
  "点击「立即刷新 EP0 状态」查看完整 64 字节寄存器解析...":
    "Click “Refresh EP0 status” to view the full 64-byte register dump...",
  "烧录器输出日志 (Programmer Console)": "Programmer Console",
  "独立 OOB 编辑/写入": "Separate OOB edit/write",
  "生成测试固件": "Generate test firmware",
  "瞬时: 0.0 KiB/s": "Now: 0.0 KiB/s",
  "硬件仿真器": "Simulator",
  "立即刷新 EP0 状态": "Refresh EP0 status",
  "签名 / 协议版本": "Signature / Protocol",
  "类型:": "Type:",
  "芯片信息": "Chip Information",
  "芯片容量:": "Chip size:",
  "设备连接": "Device Connection",
  "请选择要填充到当前缓冲区的字节数据：": "Choose the byte value to fill the current buffer:",
  "读": "Read",
  "读ID/检测": "Read ID / Detect",
  "读取": "Read",
  "读取全部状态/特征寄存器": "Read all status/feature registers",
  "跳转": "Go",
  "连接设备": "Connect",
  "断开连接": "Disconnect",
  "选择芯片型号 (支持 SPI NOR / SPI NAND / I2C 24Cxx 全系列)":
    "Select a chip (SPI NOR / SPI NAND / I2C 24Cxx)",
  "随机测试数": "Random test pattern",
  "预留": "Reserved",
  "语言 / Language": "Language",
  "serprog (预留)": "serprog (reserved)",
  "高(1)": "High (1)",
  "正在满速读取芯片...": "Reading chip at full speed...",
  "正在高速擦除芯片...": "Erasing chip...",
  "正在满速烧录写入...": "Programming chip at full speed...",
  "正在满速校验芯片数据...": "Verifying chip data...",
  "正在运行 1MB URB 吞吐基准测试...": "Running 1 MB URB throughput benchmark...",
  "只编辑主数据；OOB/ECC 由芯片片上 ECC 自动生成，OOB 标签隐藏。":
    "Edit main data only; OOB/ECC is generated by the chip and the OOB tab is hidden.",
  "主数据与 OOB 分开编辑；写入时按页拼接，OOB 标签可编辑。":
    "Edit main data and OOB separately; writes combine them per page and the OOB tab is editable.",
  "主存储器按“主区 + OOB”的物理页排列显示，OOB 直接在主区中编辑。":
    "Main memory is shown in physical page order (main + OOB); OOB is edited inline.",

  "CH341A SPI 模式": "CH341A SPI mode",
  "保存当前主缓冲区到本地 .bin 文件": "Save the current main buffer to a local .bin file",
  "填充伪随机+递增测试图案以验证满速写入与校验":
    "Fill with a pseudo-random + incremental pattern for write/verify tests",
  "复制芯片型号（用于离线查阅数据手册）": "Copy the chip model (for offline datasheet lookup)",
  "将缓冲区数据高速烧录写入到芯片 (Program)": "Program the buffer into the chip at full speed",
  "打开本地固件文件 (.bin / .hex / .rom)，支持直接拖入窗口":
    "Open a local firmware file (.bin / .hex / .rom); drag and drop is supported",
  "搜 Hex (55 AA) 或 ASCII": "Search Hex (55 AA) or ASCII",
  "擦除芯片 (NOR 硬件加速扇区擦除 / NAND 块擦除 / I2C 填 0xFF)":
    "Erase chip (NOR accelerated sector erase / NAND block erase / I2C fill 0xFF)",
  "新建/清空主存储器缓冲区 (填充 0xFF / 0x00 / 随机值)":
    "New/clear main buffer (fill 0xFF / 0x00 / random)",
  "查空检查：满速读取并检查是否全为 0xFF":
    "Blank check: full-speed read and verify all bytes are 0xFF",
  "满速校验：比对芯片数据与当前缓冲区，高亮首处差异并定位":
    "Full-speed verify against the current buffer; highlight and jump to the first difference",
  "满速读取芯片数据到主缓冲区 (Read)": "Full-speed read the chip into the main buffer",
  "点击选择或搜索芯片型号": "Click to select or search a chip",
  "烧录流程选项": "Write flow options",
  "状态寄存器读写 / 块保护解锁 / WP & HOLD 引脚控制":
    "Status register access / unprotect / WP & HOLD pin control",
  "立即中止当前正在执行的流式读写/擦除任务":
    "Abort the current streaming read/write/erase operation",
  "计算全片 CRC32、SHA-1 与非空占用率":
    "Compute full-chip CRC32, SHA-1 and non-0xFF usage",
  "读取 EP0 厂商状态与 40 位芯片唯一 UID (bRequest=0x42)":
    "Read EP0 vendor status and 40-bit chip UID (bRequest=0x42)",
  "读取 JEDEC ID (9Fh) 或扫描 I2C 总线地址 (0x50~0x57)":
    "Read JEDEC ID (9Fh) or scan I2C addresses (0x50–0x57)",
  "输入型号或 JEDEC ID 筛选，如 24C04, W25Q64, W25Q256, DS35M1GA, W25N01GV...":
    "Filter by part number or JEDEC ID, e.g. 24C04, W25Q64, W25Q256, DS35M1GA, W25N01GV...",
  "选择编程器 / 驱动模式": "Select programmer / driver mode",
  "非 0xFF 有效数据占用百分比": "Percentage of bytes that are not 0xFF",
  "预留接口，驱动尚未接入": "Reserved; driver not implemented"
};

const originalTitle = document.title;
const originalText = new WeakMap();
const appliedText = new WeakMap();
const originalAttrs = new WeakMap();
const appliedAttrs = new WeakMap();
let currentLang = "zh";
let observer = null;

const HAS_CJK = /[\u3400-\u9fff]/;
const ATTRS = ["title", "placeholder", "aria-label"];

function translateTextNode(node) {
  const current = node.nodeValue;
  if (!current || !HAS_CJK.test(current)) return;
  if (node.parentElement?.closest('#logConsole, #hexVisibleRows, #hexHeader, #snifferList')) return;
  if (appliedText.get(node) === current) return;

  const trimmed = current.trim();
  const translated = EN[trimmed];
  if (translated === undefined) {
    appliedText.delete(node);
    originalText.delete(node);
    return;
  }

  originalText.set(node, current);
  const next = current.replace(trimmed, translated);
  appliedText.set(node, next);
  node.nodeValue = next;
}

function translateAttrs(el) {
  if (!el || el.nodeType !== 1) return;
  let stored = originalAttrs.get(el);
  if (!stored) {
    stored = {};
    originalAttrs.set(el, stored);
  }
  let applied = appliedAttrs.get(el);
  if (!applied) {
    applied = {};
    appliedAttrs.set(el, applied);
  }

  for (const name of ATTRS) {
    const current = el.getAttribute(name);
    if (!current || applied[name] === current) continue;
    const trimmed = current.trim();
    const translated = EN[trimmed];
    if (translated === undefined) {
      delete applied[name];
      delete stored[name];
      continue;
    }
    stored[name] = current;
    const next = current.replace(trimmed, translated);
    applied[name] = next;
    el.setAttribute(name, next);
  }
}

function walkText(root, fn) {
  if (!root) return;
  if (root.nodeType === Node.TEXT_NODE) {
    fn(root);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    fn(node);
    node = walker.nextNode();
  }
}

function translateTree(root) {
  walkText(root, translateTextNode);
  if (root.nodeType === Node.ELEMENT_NODE) translateAttrs(root);
  root.querySelectorAll?.("*").forEach(translateAttrs);
}

function restoreTextNode(node) {
  if (appliedText.get(node) === node.nodeValue) {
    const original = originalText.get(node);
    if (original !== undefined) node.nodeValue = original;
  }
  appliedText.delete(node);
  originalText.delete(node);
}

function restoreTree(root) {
  walkText(root, restoreTextNode);
  const restoreAttrs = el => {
    const applied = appliedAttrs.get(el);
    const stored = originalAttrs.get(el);
    if (applied && stored) {
      for (const name of ATTRS) {
        if (applied[name] !== undefined && el.getAttribute(name) === applied[name]) {
          el.setAttribute(name, stored[name]);
        }
      }
    }
    appliedAttrs.delete(el);
    originalAttrs.delete(el);
  };
  if (root.nodeType === Node.ELEMENT_NODE) restoreAttrs(root);
  root.querySelectorAll?.("*").forEach(restoreAttrs);
}

function updateSwitch(lang) {
  const thumb = document.getElementById("langThumb");
  if (thumb) thumb.style.transform = lang === "en" ? "translateX(100%)" : "translateX(0)";
  const zh = document.getElementById("langZhBtn");
  const en = document.getElementById("langEnBtn");
  if (zh) zh.classList.toggle("font-bold", lang === "zh");
  if (en) en.classList.toggle("font-bold", lang === "en");
}

export function getLanguage() {
  return currentLang;
}

export function detectLanguage() {
  try {
    const saved = localStorage.getItem("ch552.lang");
    if (saved === "zh" || saved === "en") return saved;
  } catch (err) {}
  const nav = (navigator.languages?.[0] || navigator.language || "").toLowerCase();
  return nav.startsWith("zh") ? "zh" : "en";
}

export function applyLanguage(lang) {
  const next = lang === "en" ? "en" : "zh";
  const changed = next !== currentLang;
  currentLang = next;
  document.documentElement.lang = next === "en" ? "en" : "zh-CN";
  document.title = next === "en" ? (EN[originalTitle] || originalTitle) : originalTitle;

  if (next === "en") {
    translateTree(document.body);
    if (!observer) {
      observer = new MutationObserver(records => {
        for (const record of records) {
          if (record.type === "characterData") {
            translateTextNode(record.target);
          } else if (record.type === "childList") {
            record.addedNodes.forEach(node => {
              if (node.nodeType === Node.TEXT_NODE) translateTextNode(node);
              else if (node.nodeType === Node.ELEMENT_NODE) translateTree(node);
            });
          }
        }
      });
    }
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  } else {
    if (observer) observer.disconnect();
    restoreTree(document.body);
  }

  updateSwitch(next);
  return changed;
}
