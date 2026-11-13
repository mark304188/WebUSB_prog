import { ProgrammerApp } from './app/core.js';
import './app/connection.js';
import './app/chip.js';
import './app/hex-editor.js';
import './app/files.js';
import './app/operations.js';
import './app/status.js';
import './app/ui.js';

// Inline `onclick="app.xxx()"` handlers in index.html resolve this global.
globalThis.app = new ProgrammerApp();
