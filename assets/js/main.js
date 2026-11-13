import { ProgrammerApp } from './app/core.js';
import { loadSpiflashDatabase } from './chips.js';
import { detectLanguage } from './i18n.js';
import './app/connection.js';
import './app/chip.js';
import './app/hex-editor.js';
import './app/files.js';
import './app/operations.js';
import './app/status.js';
import './app/ui.js';

// Load the optional spiflash database before creating the app. If the fetch
// fails, the small built-in preset list keeps the programmer usable.
const chipDbInfo = await loadSpiflashDatabase();

// Inline `onclick="app.xxx()"` handlers in index.html resolve this global.
const app = new ProgrammerApp();
globalThis.app = app;

if (chipDbInfo.ok) {
  app.log(`spiflash 芯片库已加载: 新增 ${chipDbInfo.added} 个型号 (数据库共 ${chipDbInfo.total} 条记录)`);
} else {
  app.log(`spiflash 芯片库加载失败，仅使用内置型号: ${chipDbInfo.error}`);
}

// Follow system language changes only until the user picks a language manually.
window.addEventListener('languagechange', () => {
  let manual = false;
  try { manual = !!localStorage.getItem('ch552.lang'); } catch (err) {}
  if (!manual) app.setLanguage(detectLanguage(), { persist: false, silent: true });
});
