import { Worker } from "node:worker_threads";
import { Fault } from "../shared/fault.js";

const stopping = () => new Fault("HOST_STOPPING",503);
const cancelled = () => new Fault("CANCELLED",409,"结果查询已取消");

// The writer alone changes run records. A second lane reserves capacity for newly
// computed results so a long chart query cannot block completion of a simulation.
class ReadLane {
  queue = [];
  nextId = 0;

  submit(task, signal) {
    if (this.closed) return Promise.reject(stopping());
    if (signal?.aborted) return Promise.reject(cancelled());
    if (this.queue.length >= 96) return Promise.reject(new Fault("BUSY",409,"结果查询繁忙"));
    return new Promise((resolve, reject) => {
      const item = {task, signal, resolve, reject, id:++this.nextId};
      item.abort = () => {
        if (this.active === item) this.worker?.postMessage({cancel:item.id});
        else this.queue = this.queue.filter(i => i !== item);
        reject(cancelled());
      };
      signal?.addEventListener("abort",item.abort,{once:true});
      this.queue.push(item);
      this.pump();
    });
  }

  pump() {
    if (this.closed || this.active || !this.queue.length) return;
    const item = this.active = this.queue.shift();
    try {
      if (!this.worker) {
        const worker = this.worker = new Worker(new URL("./result-thread.js", import.meta.url));
        const lost = () => {
          if (worker !== this.worker) return;
          this.worker = undefined;
          this.finish(undefined, new Fault("RESULT_READER_FAILED",503,"结果读取进程异常退出"));
        };
        worker.once("error", lost);
        worker.once("exit", lost);
        worker.on("message", ({id, value, error}) => {
          if (worker !== this.worker || this.active?.id !== id) return;
          this.finish(value, error && new Fault(error.code,error.status,error.message,error.context));
        });
      }
      this.worker.ref();
      this.worker.postMessage({id:item.id, task:item.task});
    } catch (error) {
      this.finish(undefined,error);
    }
  }

  finish(value, error) {
    const item = this.active;
    if (!item) return;
    this.active = undefined;
    item.signal?.removeEventListener("abort",item.abort);
    this.worker?.unref();
    this.drained?.();
    if (error) item.reject(error);
    else item.resolve(value);
    this.pump();
  }

  async close() {
    this.closed = true;
    for (const item of this.queue.splice(0)) {
      item.signal?.removeEventListener("abort", item.abort);
      item.reject(stopping());
    }
    if (this.active) {
      this.active.reject(stopping());
      this.worker?.postMessage({cancel:this.active.id});
      // Give an in-flight reaction subprocess a chance to handle the abort.
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 5000);
        this.drained = () => { clearTimeout(timer); resolve(); };
      });
      this.finish(undefined,stopping());
    }
    const worker = this.worker;
    this.worker = undefined;
    await worker?.terminate();
  }
}

export class ResultReader {
  queries = new ReadLane();
  verification = new ReadLane();
  read(task, signal) { return this.queries.submit(task, signal); }
  verify(task, signal) { return this.verification.submit(task, signal); }
  close() { return Promise.all([this.queries.close(),this.verification.close()]); }
}
