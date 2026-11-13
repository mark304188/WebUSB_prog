// Built-in presets for protocols not covered by the spiflash database (I2C 24Cxx).
// SPI NOR/NAND presets are loaded from assets/data/spiflash.json.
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

];

let chipDbPromise = null;

/**
 * Load the merged SPI flash database generated from spiflash.
 * The built-in presets stay first; generated entries are de-duplicated by
 * name/JEDEC id so existing presets and their UI labels keep priority.
 */
export async function loadSpiflashDatabase() {
  if (chipDbPromise) return chipDbPromise;

  chipDbPromise = (async () => {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      let response;
      try {
        response = await fetch(new URL('../data/spiflash.json', import.meta.url), { signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      const chips = Array.isArray(payload.chips) ? payload.chips : [];

      const normalizeName = name => String(name || '').split('[')[0].trim().toLowerCase();
      const knownNames = new Set(CHIP_DATABASE.map(chip => normalizeName(chip.name)));
      const knownIds = new Set();
      for (const chip of CHIP_DATABASE) {
        if (Number.isFinite(chip.jedec)) knownIds.add(chip.jedec);
        if (Array.isArray(chip.ids)) chip.ids.forEach(id => knownIds.add(id));
      }

      let added = 0;
      const sorted = chips
        .filter(chip => chip && chip.name && Number.isFinite(Number(chip.size)))
        .sort((a, b) => `${a.vendor || ''} ${a.name}`.localeCompare(`${b.vendor || ''} ${b.name}`));

      for (const chip of sorted) {
        const isNand = chip.type === 'SPI_NAND';
        const ids = (Array.isArray(chip.ids) ? chip.ids : [chip.jedec])
          .map(Number)
          .filter(Number.isFinite);
        const jedec = Number(chip.jedec);
        if (!ids.length && !Number.isFinite(jedec)) continue;
        if (ids.length === 0 && Number.isFinite(jedec)) ids.push(jedec);

        const normalized = normalizeName(chip.name);
        if (knownNames.has(normalized)) continue;
        if (ids.some(id => knownIds.has(id))) continue;

        const entry = {
          name: String(chip.name),
          type: isNand ? 'SPI_NAND' : 'SPI_NOR',
          vendor: String(chip.vendor || 'UNKNOWN'),
          size: Number(chip.size),
          page: Number(chip.page) || (isNand ? 2048 : 256),
          erase: Number(chip.erase) || (isNand ? 131072 : 4096),
          jedec: Number.isFinite(jedec) ? jedec : ids[0],
          ids,
          addr4B: !!chip.addr4B,
          aliases: Array.isArray(chip.aliases) ? chip.aliases.map(String) : []
        };
        if (isNand) entry.oob = Number(chip.oob) || 64;

        CHIP_DATABASE.push(entry);
        knownNames.add(normalized);
        ids.forEach(id => knownIds.add(id));
        added++;
      }

      return { ok: true, total: chips.length, added, error: null };
    } catch (err) {
      return { ok: false, total: 0, added: 0, error: err.message };
    }
  })();

  return chipDbPromise;
}
