import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


REPO = Path(__file__).resolve().parents[1]


class WorkerLifetimeTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        (self.root / ".aw-writer.lock").write_text('{"nonce":"test"}', encoding="utf-8")

    def start_worker(self):
        # Include both Python stacks in CI output if a worker stalls.
        probe = ("import faulthandler, runpy, sys; "
                 "faulthandler.dump_traceback_later(35, exit=True); "
                 "sys.argv = sys.argv[1:]; runpy.run_path(sys.argv[0], run_name='__main__')")
        process = subprocess.Popen(
            [sys.executable, "-c", probe, str(REPO / "host" / "worker_entry.py"),
             str(self.root), "test", "--numpy", "--self-check"],
            env={**os.environ, "PYTHONPATH": str(REPO / "core"), "PYTHONUTF8": "1"},
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        )
        self.addCleanup(process.__exit__, None, None, None)
        self.addCleanup(process.kill)
        return process

    def test_self_check_exits_while_host_keeps_stdin_open(self):
        process = self.start_worker()
        code = process.wait(timeout=45)
        self.assertEqual(code, 0, process.stderr.read().decode(errors="replace"))
        self.assertEqual(json.load(process.stdout)["engine"], "numpy")

    def test_lost_host_stops_worker_waiting_for_compute_lock(self):
        with (self.root / ".aw-compute.lock").open("w+b") as lock:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock, fcntl.LOCK_EX)
            process = self.start_worker()
            with self.assertRaises(subprocess.TimeoutExpired):
                process.wait(timeout=0.3)
            process.stdin.close()
            self.assertEqual(process.wait(timeout=10), 125)
