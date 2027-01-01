import { Fault } from "../shared/fault.js";

// A lost exit receipt or an incomplete journal write latches the slot for
// this host's lifetime. Only transient contention may keep a review alive.
export const isolationAdvice="计算槽已隔离。请确认旧计算进程已退出，再重启计算宿主并复核运行记录。";

export function requireHealthySlot(runs,code="BUSY") {
  if (runs.quarantined) throw new Fault(code,409,isolationAdvice,{reason_code:"slot_quarantined"});
}

export class SlotBusy extends Fault {
  constructor() {super("BUSY",409,"计算或环境准备占用运行槽，请结束后再试");}
}

export function ensureFree(runs) {
  if (runs.shutdown.signal.aborted) throw new Fault("HOST_STOPPING",503);
  requireHealthySlot(runs);
  if (runs.active || runs.warming || runs.environmentBusy?.()) throw new SlotBusy();
}
