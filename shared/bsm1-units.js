// Reporting units of the fixed BSM1 (ASM1) components. The template stores bare mg/L; these
// carry the basis that the benchmark reports against.
export const alkalinityUnit = "mol HCO₃⁻/m³";

export function bsm1ConcentrationUnit(component) {
  if (component === "S_ALK") return alkalinityUnit;
  if (component === "S_O") return "mg O₂/L";
  if (component === "TSS") return "mg/L";
  if (["S_NH", "S_NO", "S_ND", "X_ND"].includes(component)) return "mg N/L";
  return "mg COD/L";
}
