import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-jobs/view";
import type {} from "@deepseek-ai/dsh-llm/types";
declare module "@deepseek-ai/dsh-llm/types" {
  interface MessageSourceMap {
    "autowater-proposal": {
      kind: "autowater-proposal"; form: "notice"; summary: string;
      proposalId: string; projectId: string; revision: number;
    };
  }
}
declare module "@deepseek-ai/dsh-jobs/view" {
  interface JobKindMap {
    "aw-sim": "aw-sim";
  }
}
export declare const name: "autowatersimu-lite";
export declare const inject: string[];
export declare function apply(ctx: Context): void;
