#!/usr/bin/env python3
"""N4b-1: CSS 主题变量逐一对照 Color.kt 权威值（亮/暗两态）。

用法（仓库根）：python3 design/runtime-evidence/n4b-token-parity-check.py
输出：design/runtime-evidence/n4b-token-parity.txt；有 mismatch 时退出码 1。
"""
import re
import sys
from pathlib import Path

KT = Path("composeApp/src/commonMain/kotlin/com/kapp/tenon/ui/theme/Color.kt")
CSS = Path("desktop-native/ui/src/theme.css")
OUT = Path("design/runtime-evidence/n4b-token-parity.txt")

kt, css = KT.read_text(), CSS.read_text()
vals = {n: h.upper() for n, h in re.findall(r"val (\w+) = Color\(0xFF([0-9A-Fa-f]{6})\)", kt)}
# lightColorScheme / darkColorScheme 里的 container 对是 Color.kt 里已验证的小字组合
for sym, h in re.findall(r"(secondaryContainer|errorContainer|onSecondaryContainer|onErrorContainer) = Color\(0xFF([0-9A-Fa-f]{6})\)", kt):
    vals.setdefault("Light" + sym, h.upper())

light = css.split(":root {", 1)[1].split("}", 1)[0]
dark = css.split(':root[data-theme="dark"] {', 1)[1].split("}", 1)[0]

LIGHT = {
    "--relay-primary": "RelayPrimary", "--relay-primary-light": "RelayPrimaryLight",
    "--relay-primary-dark": "RelayPrimaryDark", "--relay-accent": "RelayAccent",
    "--relay-accent-light": "RelayAccentLight", "--relay-success": "RelaySuccess",
    "--relay-error": "RelayError", "--relay-info": "RelayInfo",
    "--relay-bg": "RelayLightBackground", "--relay-surface": "RelayLightSurface",
    "--relay-surface-variant": "RelayLightSurfaceVariant",
    "--relay-on-surface": "RelayLightOnSurface",
    "--relay-on-surface-variant": "RelayLightOnSurfaceVariant",
    "--relay-outline": "RelayLightOutline",
    "--relay-secondary-container": "LightsecondaryContainer",
    "--relay-on-secondary-container": "LightonSecondaryContainer",
    "--relay-error-container": "LighterrorContainer",
    "--relay-on-error-container": "LightonErrorContainer",
}
DARK = {
    "--relay-bg": "RelayDarkBackground", "--relay-surface": "RelayDarkSurface",
    "--relay-surface-variant": "RelayDarkSurfaceVariant",
    "--relay-on-surface": "RelayDarkOnSurface",
    "--relay-on-surface-variant": "RelayDarkOnSurfaceVariant",
    "--relay-outline": "RelayDarkOutline",
}

lines, bad = [], 0
for label, block, mapping in (("light", light, LIGHT), ("dark", dark, DARK)):
    for var, name in mapping.items():
        m = re.search(re.escape(var) + r":\s*#([0-9A-Fa-f]{6})", block)
        got = m.group(1).upper() if m else None
        want = vals.get(name)
        ok = got is not None and want is not None and got == want
        if not ok: bad += 1
        lines.append(f"[{label}] {var} = {('#'+got) if got else 'MISSING'} vs {name} {('#'+want) if want else 'NOT-FOUND'} -> {'OK' if ok else 'MISMATCH'}")
OUT.write_text("\n".join(lines) + "\n")
print("\n".join(lines))
print("mismatch count:", bad)
sys.exit(1 if bad else 0)
