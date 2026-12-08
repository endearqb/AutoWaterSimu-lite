// Unclassified failures reach the client as a generic code; keep the cause in the Host log.
export function logUnexpected(ctx, where, err) {
  const text = "autowatersimu " + where + ": " + (err?.stack || String(err));
  if (typeof ctx?.logger?.warn === "function") ctx.logger.warn(text);
  else console.warn(text);
}
