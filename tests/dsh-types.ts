// Compile against the host SDK so a moved declaration merge cannot silently drop Lite events.
import "../host/index.js";
import type { JobKind } from "@deepseek-ai/dsh-jobs/view";
import type { MessageSource } from "@deepseek-ai/dsh-llm/types";
import { createUserMessage } from "@deepseek-ai/dsh-llm/message";

export const jobKind: JobKind = "aw-sim";
const source: MessageSource = {
  kind: "autowater-proposal", form: "notice", summary: "继续建模",
  proposalId: "proposal", projectId: "project", revision: 1,
};
createUserMessage({ source, content: [{ type: "text", text: source.summary }] });
