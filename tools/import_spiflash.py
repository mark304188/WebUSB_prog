#!/usr/bin/env python3
"""Regenerate assets/data/spiflash.json from the spiflash package.

Usage (from a local checkout of the spiflash project):

    PYTHONPATH=/path/to/spiflash/src \
        python3 tools/import_spiflash.py assets/data/spiflash.json

The generated file only contains static chip metadata. The web app fetches it
using a relative URL; no host is baked into the application.
"""

import json
import sys
from pathlib import Path

import spiflash


def main() -> int:
    out_path = Path(sys.argv[1] if len(sys.argv) > 1 else "assets/data/spiflash.json")
    database = spiflash.database()
    chips = []

    for flash in database.flashes:
        if flash.type not in ("nor", "nand"):
            continue
        ids = [int.from_bytes(raw, "big") for raw in flash.ids]
        if not ids:
            continue

        is_nand = flash.type == "nand"
        entry = {
            "name": flash.name,
            "vendor": flash.manufacturer or "",
            "type": "SPI_NAND" if is_nand else "SPI_NOR",
            "size": flash.size,
            "page": flash.page_size or (2048 if is_nand else 256),
            "erase": (flash.sector_size or 131072) if is_nand else 4096,
            "jedec": ids[0],
            "ids": ids,
            "addr4B": bool(
                flash.address_bytes == "4"
                or (
                    flash.address_bytes == "3 or 4"
                    and flash.size
                    and flash.size > 16 * 1024 * 1024
                )
            ),
        }
        aliases = [name for name in flash.names if name != flash.name]
        if aliases:
            entry["aliases"] = aliases
        if is_nand:
            entry["oob"] = flash.oob_size or 64
        chips.append(entry)

    payload = {"format": 1, "source": "spiflash", "chips": chips}
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    print(f"Wrote {len(chips)} chips to {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
