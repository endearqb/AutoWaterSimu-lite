"""Run the pinned CLI in this process and stop it on loss of the host pipe."""
import json
import os
from pathlib import Path
import runpy
import sys
import threading
import time


def lock_compute(lock):
    if os.name != "nt":
        import fcntl
        fcntl.flock(lock, fcntl.LOCK_EX)
        return
    import ctypes
    from ctypes import wintypes
    import msvcrt
    # Lock byte zero even in an empty file. Closing the handle releases the lock.
    lock_file = ctypes.WinDLL("kernel32", use_last_error=True).LockFile
    lock_file.argtypes = [wintypes.HANDLE, *([wintypes.DWORD] * 4)]
    lock_file.restype = wintypes.BOOL
    handle = msvcrt.get_osfhandle(lock.fileno())
    while not lock_file(handle, 0, 0, 1, 0):
        error = ctypes.get_last_error()
        if error != 33:  # ERROR_LOCK_VIOLATION
            raise ctypes.WinError(error)
        time.sleep(0.1)


def watch_host():
    try:
        # A blocking Windows CRT read holds the descriptor lock. SciPy also
        # probes stdin during import, so monitor the pipe on a separate fd.
        fd = os.dup(0) if os.name == "nt" else 0
        while os.read(fd, 16):
            pass
    finally:
        os._exit(125)


root, nonce, *arguments = sys.argv[1:]
threading.Thread(target=watch_host, daemon=True).start()
with open(Path(root) / ".aw-compute.lock", "a+b") as lock:
    lock_compute(lock)
    if json.loads((Path(root) / ".aw-writer.lock").read_bytes())["nonce"] != nonce:
        sys.exit(125)
    if arguments[0] != "--numpy":
        raise ValueError("AutoWaterSimu Lite 需要 NumPy 引擎")
    sys.argv = ["numpy_worker", *arguments[1:]]
    runpy.run_path(str(Path(__file__).with_name("numpy_worker.py")), run_name="__main__")
