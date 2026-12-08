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


def wait_for_host_disconnect():
    if os.name != "nt":
        while os.read(0, 16):
            pass
        return
    import ctypes
    from ctypes import wintypes
    import msvcrt
    # The host keeps the pipe open throughout the job. Avoid a blocking CRT
    # read on Windows, including during SciPy import and interpreter shutdown.
    peek = ctypes.WinDLL("kernel32", use_last_error=True).PeekNamedPipe
    peek.argtypes = [wintypes.HANDLE, wintypes.LPVOID, wintypes.DWORD,
                     wintypes.LPDWORD, wintypes.LPDWORD, wintypes.LPDWORD]
    peek.restype = wintypes.BOOL
    handle = msvcrt.get_osfhandle(0)
    available = wintypes.DWORD()
    while peek(handle, None, 0, None, ctypes.byref(available), None):
        if available.value:
            os.read(0, min(available.value, 4096))
        else:
            time.sleep(0.1)


def watch_host():
    try:
        wait_for_host_disconnect()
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
