import { spawn } from "node:child_process";
import { once } from "node:events";

function collect(stream, limit) {
  let buffer = Buffer.alloc(0), lossy = false;
  stream.on("data", chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    if (buffer.length > limit) { lossy = true; buffer = buffer.subarray(-limit); }
  });
  return { readFrom: () => ({ text: buffer.toString("utf8"), lossy }) };
}

export function packageContext() {
  let job;
  const ctx = {
    subprocess: { spawn({ argv, env, cwd, signal, stdio }) {
      const child = spawn(argv[0], argv.slice(1), { cwd, env: { ...process.env, ...env }, signal, windowsHide: true, stdio: "pipe" });
      const stdout = collect(child.stdout, stdio.stdout.maxBytes), stderr = collect(child.stderr, stdio.stderr.maxBytes);
      const done = once(child, "close").then(([exitCode, signal]) => {
        if (exitCode !== 0) console.error(stderr.readFrom(0).text.slice(-2000));
        return { exitCode, signal };
      });
      return { done, collected: { stdout, stderr }, waitForExit: () => done };
    } },
    jobs: {
      start({ run }) { job = run({ id: "test-job", append() {} }).done; return "test-job"; },
      wait: () => job,
    },
  };
  return {ctx, waitForJob: () => job};
}
