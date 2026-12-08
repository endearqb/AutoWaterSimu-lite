"""Build Lite's portable CPU runtime from pinned, public CPython, NumPy and SciPy archives."""
import argparse
import hashlib
import json
import shutil
import stat
import subprocess
import tarfile
import tempfile
import urllib.request
import zipfile
from pathlib import Path, PurePosixPath
from urllib.parse import quote

PBS = "https://github.com/astral-sh/python-build-standalone/releases/download/20260807/"
PYPI = "https://files.pythonhosted.org/packages/"
TARGETS = {
    "macos-arm64": (
        ("cpython-3.11.15+20260807-aarch64-apple-darwin-pgo+lto-full.tar.zst", PBS, "0d48b2684798ae30ab055f035720212bcb67ba6eda7e37c1426214e35e099186"),
        ("numpy-1.26.4-cp311-cp311-macosx_11_0_arm64.whl", PYPI + "1a/2e/151484f49fd03944c4a3ad9c418ed193cfd02724e138ac8a9505d056c582/", "edd8b5fe47dab091176d21bb6de568acdd906d1887a4584a15a9a96a1dca06ef"),
        ("scipy-1.16.1-cp311-cp311-macosx_12_0_arm64.whl", PYPI + "47/18/8e355edcf3b71418d9e9f9acd2708cc3a6c27e8f98fde0ac34b8a0b45407/", "6e5c2f74e5df33479b5cd4e97a9104c511518fbd979aa9b8f6aec18b2e9ecae7"),
    ),
    "windows-x64": (
        ("cpython-3.11.15+20260807-x86_64-pc-windows-msvc-pgo-full.tar.zst", PBS, "baa2259ce16639d430ecf3c593c16dda62d89a56a5e46d7e4feed652efc54cdd"),
        ("numpy-1.26.4-cp311-cp311-win_amd64.whl", PYPI + "3f/6b/5610004206cf7f8e7ad91c5a85a8c71b2f2f8051a0c0c4d5916b76d6cbb2/", "cd25bcecc4974d09257ffcd1f098ee778f7834c3ad767fe5db785be9a4aa9cb2"),
        ("scipy-1.16.1-cp311-cp311-win_amd64.whl", PYPI + "c4/94/994369978509f227cba7dfb9e623254d0d5559506fe994aef4bea3ed469c/", "226652fca853008119c03a8ce71ffe1b3f6d2844cc1686e8f9806edafae68596"),
    ),
}


def sha256(file):
    with file.open("rb") as data:
        return hashlib.file_digest(data, "sha256").hexdigest()


def fetch(cache, row):
    name, base, digest = row
    path = cache / name
    if not path.exists():
        with tempfile.TemporaryDirectory(dir=cache) as tmp:
            stage = Path(tmp) / name
            with urllib.request.urlopen(base + quote(name), timeout=120) as response, stage.open("wb") as dest:
                shutil.copyfileobj(response, dest)
            if sha256(stage) != digest:
                raise ValueError(f"Download checksum mismatch: {name}")
            stage.replace(path)
    if sha256(path) != digest:
        raise ValueError(f"Cache checksum mismatch: {name}")
    return path


def python_name(name, mac):
    if name.startswith("python/licenses/") or name == "python/PYTHON.json":
        return name.replace("python/", "licenses/python-build-standalone/", 1)
    if not name.startswith("python/install/"):
        return None
    rel = PurePosixPath(name.removeprefix("python/install/"))
    if {"site-packages", "__pycache__", "ensurepip", "test", "idlelib", "tkinter"}.intersection(rel.parts):
        return None
    if mac:
        if not (rel.as_posix() == "bin/python3.11" or rel.parts[0] == "lib" and rel.suffix not in (".pyc", ".a")):
            return None
    elif rel.parts[0] == "DLLs":
        if rel.name.startswith(("_test", "_ctypes_test", "_tkinter", "tcl", "tk8")):
            return None
    elif rel.parts[0] != "Lib" and not (len(rel.parts) == 1 and (rel.suffix.lower() == ".dll" or rel.name in ("python.exe", "LICENSE.txt"))):
        return None
    return "python/" + rel.as_posix()


def build(target, cache, out, tag):
    cache.mkdir(parents=True, exist_ok=True)
    out.mkdir(parents=True, exist_ok=True)
    specs = TARGETS[target]
    python, *wheels = [fetch(cache, row) for row in specs]
    mac = target == "macos-arm64"
    site = "python/" + ("lib/python3.11" if mac else "Lib") + "/site-packages/"
    name = f"autowatersimu-lite-{target}.zip"
    items = {}
    with tempfile.TemporaryDirectory(dir=out) as tmp:
        tar_path = Path(tmp) / "python.tar"
        decoder = ("import {pipeline} from 'node:stream/promises'; import {createZstdDecompress} from 'node:zlib';"
                   "await pipeline(process.stdin,createZstdDecompress(),process.stdout)")
        with python.open("rb") as src, tar_path.open("wb") as dest:
            subprocess.run(["node", "--input-type=module", "-e", decoder], stdin=src, stdout=dest, check=True)
        with tarfile.open(tar_path) as tar:
            for entry in tar:
                dest = python_name(entry.name, mac) if entry.isfile() else None
                if dest:
                    items[dest] = (tar.extractfile(entry).read(), entry.mode & 0o111)
        for wheel in wheels:
            with zipfile.ZipFile(wheel) as z:
                for entry in z.infolist():
                    rel = PurePosixPath(entry.filename)
                    if entry.is_dir() or "tests" in rel.parts or rel.parts[0].endswith(".data"):
                        continue
                    if site + str(rel) in items:
                        raise ValueError(f"Wheel file collision: {rel}")
                    items[site + str(rel)] = (z.read(entry), (entry.external_attr >> 16) & 0o111)
        sources = {file: {"url": base + quote(file), "sha256": digest} for file, base, digest in specs}
        items["licenses/SOURCES.json"] = (json.dumps(sources, indent=2).encode(), 0)
        packed = Path(tmp) / name
        with zipfile.ZipFile(packed, "x") as z:
            for dest, (data, executable) in sorted(items.items()):
                if any(p in ("", ".", "..") for p in dest.split("/")) or any(c in dest for c in "\\:\r\n\0"):
                    raise ValueError(f"Invalid archive path: {dest!r}")
                info = zipfile.ZipInfo(dest, (2026, 1, 1, 0, 0, 0))
                info.create_system = 3
                info.external_attr = (stat.S_IFREG | (0o755 if executable else 0o644)) << 16
                z.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=5)
        manifest = dict(format=1, platform="darwin" if mac else "win32", arch="arm64" if mac else "x64",
                        filename=name, python="3.11.15", dependencies={"numpy": "1.26.4", "scipy": "1.16.1"},
                        bytes=packed.stat().st_size, expanded_bytes=sum(len(d) for d, _ in items.values()),
                        files=len(items), sha256=sha256(packed),
                        url=f"https://github.com/endearqb/AutoWaterSimu-lite/releases/download/{tag}/{name}")
        packed.replace(out / name)
        filename = "compute-manifest.json" if mac else "compute-manifest-windows-x64.json"
        (out / filename).write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        print(name, manifest["bytes"], manifest["sha256"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", choices=TARGETS)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--tag", required=True)
    args = parser.parse_args()
    build(args.target, args.cache, args.out, args.tag)
