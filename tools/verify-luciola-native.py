#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""打包前校验：luciola native 库与 Kotlin bindings 的 UniFFI 契约必须逐项一致。

为什么要这道门禁（2026-11-05 真机事故）
--------------------------------------
`luciola-jvm 0.9.0` 的 `IntegrityCheckingUniffiLib` 在类初始化时逐项调用
`uniffi_luciola_uniffi_checksum_<name>()`，把 native 库返回的 short 与 bindings 里
编译进去的常量比对；不一致就抛 `UniFFI API checksum mismatch`，**桌面端启动即崩**。
当时 `desktopApp/resources/common/native/` 里躺着一份从 luciola 0.10.0 源码编出来的
dylib（3,800,736 B），而 Gradle 依赖是 0.9.0：71 项里有 10 项对不上。
`copyLuciolaNative` 原先只检查「文件存在」，于是一个必崩的安装包被正常产出。

二进制不入库（见 `desktopApp/resources/common/native/README.md`），所以光把本机那份
换掉不能防止复发。这道工具在**打包前**把「存在」升级成「契约一致」：

  * 用 `javap -c -p` 从 bindings jar 读出期望 checksum 和 contract version；
  * 用 `ctypes` 加载待打包的 native 库，逐项调用同名导出函数比 short；
  * 缺函数 / 值不同 / contract version 不同 ⇒ 非零退出，Gradle 打包直接失败。

CR 补强（checksum 项数必须钉死）：过去只在「一项都没读到」时报错。若 bindings 换了
生成方式、正则只匹配到少数几项，而这几项恰好与 dylib 一致 ⇒ 门禁全绿，剩下未比对的
项可能正是启动即崩的那几个。现在默认要求 **85 项**（公开 0.11.0 bindings 的实测值，
见 design/runtime-evidence/2026-11-20-n0-luciola-version-unify.md）；升版时显式同步
`--expect-checksums` 与版本钉，不许靠放宽项数让门禁变绿。contract version 读不到同样
硬失败——不比对不等于通过。

用法::

    python3 tools/verify-luciola-native.py \
        --jar /path/to/luciola-jvm-0.11.0.jar \
        --dylib /path/to/libluciola_uniffi.dylib

`desktopApp` 的 `verifyLuciolaNative` 任务会在 `createDistributable` 前自动调用它，
jar 从 `runtimeClasspath` 解析，不需要写死任何个人路径。
"""
from __future__ import annotations

import argparse
import ctypes
import hashlib
import os
import re
import shutil
import subprocess
import sys

INTEGRITY_CLASS = "uniffi.luciola_uniffi.IntegrityCheckingUniffiLib"
# javap 里 `uniffiCheckApiChecksums` 的形状：
#   invokestatic #32 // Method uniffi_luciola_uniffi_checksum_func_x:()S
#   sipush       -15986
CHECKSUM_CALL = re.compile(r"Method\s+(uniffi_luciola_uniffi_checksum_\w+):\(\)S")
SIPUSH = re.compile(r"\bsipush\s+(-?\d+)")
BIPUSH = re.compile(r"\bbipush\s+(-?\d+)")
CONTRACT_FN = "ffi_luciola_uniffi_uniffi_contract_version"
# bindings 的实测项数。0.11.0 = 85 项 / contract 29；0.13.0 = 129 项 / contract 29
# （新增 WAN FFI 面：connectWanStream / WanDataStream / WanConfig / WanRelayConfig /
# WanChannelKind / identityFingerprint / WanFfiException 三个子类）。
# 升版必须显式改这个数字并记证据，**不许**靠放宽项数让门禁变绿。
# 与 gradle/libs.versions.toml 的版本钉同源；升版必须一起改，并在证据里写新读数。
EXPECTED_CHECKSUM_COUNT = 129


def find_javap(explicit: str | None) -> str:
    if explicit:
        return explicit
    java_home = os.environ.get("JAVA_HOME")
    if java_home:
        candidate = os.path.join(java_home, "bin", "javap")
        if os.path.isfile(candidate):
            return candidate
    found = shutil.which("javap")
    if not found:
        raise SystemExit(
            "找不到 javap：请设 JAVA_HOME 或 --javap <jdk/bin/javap>。"
            "没有它就无法从 bindings jar 读出期望 checksum，不许跳过校验。"
        )
    return found


def expected_from_jar(javap: str, jar: str) -> tuple[int | None, list[tuple[str, int]]]:
    if not os.path.isfile(jar):
        raise SystemExit(f"bindings jar 不存在：{jar}")
    proc = subprocess.run(
        [javap, "-c", "-p", "-classpath", jar, INTEGRITY_CLASS],
        capture_output=True, text=True,
    )
    if proc.returncode != 0:
        raise SystemExit(f"javap 读不出 {INTEGRITY_CLASS}：{proc.stderr.strip()}")
    lines = proc.stdout.splitlines()
    expected: list[tuple[str, int]] = []
    seen: set[str] = set()
    contract: int | None = None
    for i, line in enumerate(lines):
        m = CHECKSUM_CALL.search(line)
        if m:
            name = m.group(1)
            # sipush 紧跟在 invokestatic 之后（通常就是下一行），给一点余量。
            for nxt in lines[i + 1:i + 4]:
                v = SIPUSH.search(nxt)
                if v:
                    if name not in seen:
                        seen.add(name)
                        expected.append((name, int(v.group(1))))
                    break
        b = BIPUSH.search(line)
        if b and contract is None:
            # `uniffiCheckContractVersion` 里 bipush <version> 后紧接着读 native contract version
            if any(CONTRACT_FN in x for x in lines[i + 1:i + 5]):
                contract = int(b.group(1))
    if not expected:
        raise SystemExit(
            "bindings jar 里一个 checksum 常量都没读到 —— 正则失效或 bindings 换了生成方式，"
            "宁可报错也不许静默放行（空集合会让这道校验永远绿）。"
        )
    return contract, expected


def to_i16(v: int) -> int:
    """bindings 里的 sipush 是 signed short，native 返回的是 unsigned short。"""
    return ctypes.c_int16(v & 0xFFFF).value


def parse_gate_issues(contract: int | None, expected_count: int, expect_count: int) -> list[str]:
    """纯函数：量具读到的判据是否完整。空集/部分解析/读不到 contract 都算没验到。"""
    issues: list[str] = []
    if expected_count == 0:
        issues.append("bindings jar 里一个 checksum 常量都没读到（正则失效或生成方式变了）")
    elif expected_count != expect_count:
        issues.append(
            f"bindings jar 只读到 {expected_count} 项 checksum，期望 {expect_count} 项 —— "
            "部分解析会让未被比对的项静默放行；升版请显式同步 --expect-checksums 并记证据"
        )
    if contract is None:
        issues.append("bindings jar 里读不到 contract version —— 少比对一项就是假绿")
    return issues


def self_test() -> int:
    """反向自检：项数少/为 0/contract 缺失必须报红，完整读数必须放行。"""
    failures = 0

    def show(name: str, want_bad: bool, got: list[str]) -> None:
        nonlocal failures
        ok = bool(got) == want_bad
        print(("  ok   " if ok else "  FAIL ") + name + " — " + (str(got) if got else "无命中"))
        if not ok:
            failures += 1

    show("完整 85 项 + contract 放行", False, parse_gate_issues(29, EXPECTED_CHECKSUM_COUNT, EXPECTED_CHECKSUM_COUNT))
    show("只读到 3 项必须红", True, parse_gate_issues(29, 3, EXPECTED_CHECKSUM_COUNT))
    show("读到 0 项必须红", True, parse_gate_issues(29, 0, EXPECTED_CHECKSUM_COUNT))
    show("contract 读不到必须红", True, parse_gate_issues(None, EXPECTED_CHECKSUM_COUNT, EXPECTED_CHECKSUM_COUNT))
    show("signed/unsigned 换算", False, [] if to_i16(0xFFFE) == -2 else ["to_i16 换算错"])
    if failures:
        print(f"量具自检失败 {failures} 项")
        return 1
    print("verify-luciola-native 量具自检全过（项数/contract 缺一即红）")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--jar", default=None, help="luciola-jvm-*.jar（bindings，期望值来源）")
    ap.add_argument("--dylib", default=None, help="待打包的 libluciola_uniffi.{dylib,so,dll}")
    ap.add_argument("--javap", default=None, help="javap 路径；默认 JAVA_HOME/bin/javap 或 PATH")
    ap.add_argument("--expect-checksums", type=int, default=EXPECTED_CHECKSUM_COUNT,
                    help=f"bindings 应有的 checksum 项数（默认 {EXPECTED_CHECKSUM_COUNT}，升版才改）")
    ap.add_argument("--self-test", action="store_true", help="量具自检：项数/contract 缺失必须红")
    args = ap.parse_args()
    if args.self_test:
        return self_test()
    if not args.jar or not args.dylib:
        ap.error("正常运行必须给 --jar 与 --dylib（或改跑 --self-test）")

    javap = find_javap(args.javap)
    contract, expected = expected_from_jar(javap, args.jar)
    gate_issues = parse_gate_issues(contract, len(expected), args.expect_checksums)
    if gate_issues:
        for line in gate_issues:
            print("FAIL " + line, file=sys.stderr)
        return 1

    if not os.path.isfile(args.dylib):
        raise SystemExit(f"native 库不存在：{args.dylib}")
    digest = hashlib.sha256(open(args.dylib, "rb").read()).hexdigest()
    size = os.path.getsize(args.dylib)
    print(f"dylib    = {args.dylib}")
    print(f"sha256   = {digest}")
    print(f"size     = {size}")
    print(f"jar      = {args.jar}")
    print(f"bindings = {len(expected)} 项 checksum, contract version {contract}")

    try:
        lib = ctypes.CDLL(args.dylib)
    except OSError as exc:
        print(f"FAIL 无法加载 native 库：{exc}")
        return 1

    bad: list[tuple[str, object, object]] = []
    cv_fn = getattr(lib, CONTRACT_FN, None)
    if cv_fn is None:
        bad.append((CONTRACT_FN, contract, "MISSING"))
        native_contract = None
    else:
        cv_fn.restype = ctypes.c_uint32
        native_contract = int(cv_fn())
        if contract is not None and native_contract != contract:
            bad.append((CONTRACT_FN, contract, native_contract))

    for name, want in expected:
        fn = getattr(lib, name, None)
        if fn is None:
            bad.append((name, want, "MISSING"))
            continue
        fn.restype = ctypes.c_uint16
        got = to_i16(int(fn()))
        if got != want:
            bad.append((name, want, got))

    print(f"checksums: {len(expected)} checked, {len(bad)} mismatch")
    for item in bad[:20]:
        print("   ", item)
    if len(bad) > 20:
        print(f"    ... 另有 {len(bad) - 20} 项")
    if bad:
        print(
            "VERDICT= MISMATCH\n"
            "native 库与 Kotlin bindings 不是同一个 luciola 版本，装到用户机器上会\n"
            "`UniFFI API checksum mismatch` 启动即崩。请用与 gradle/libs.versions.toml\n"
            "里 luciola 版本对应的源码重新构建，并把 TENON_LUCIOLA_NATIVE 指到它的 release 目录。"
        )
        return 1
    print(f"VERDICT= MATCH (contract version {native_contract})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
