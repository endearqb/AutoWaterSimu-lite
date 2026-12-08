export const weatherNames = Object.freeze({ dry: "旱天", rain: "雨天", storm: "暴雨" });

/** @returns {"dry" | "rain" | "storm" | undefined} */
export function weatherOf(benchmark) {
  if (benchmark === "bsm1_open_dry") return "dry";
  if (benchmark === "bsm1_open_rain") return "rain";
  if (benchmark === "bsm1_open_storm") return "storm";
}
