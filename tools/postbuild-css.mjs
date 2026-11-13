import { readFile, writeFile } from 'node:fs/promises';

const file = new URL('../assets/css/tailwind.css', import.meta.url);
let css = await readFile(file, 'utf8');

// Keep the MIT attribution, but drop any external host baked into the banner.
css = css.replace(/(\/\*! tailwindcss[^*]*\|\s*MIT License)\s*\|[^*]*\*\//, '$1 */');

await writeFile(file, css);
