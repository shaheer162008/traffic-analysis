import type { Detection, FlaggedVehicle } from "../types";

function normalizePlateLocal(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function ocrFoldPlateLocal(value: string): string {
  return normalizePlateLocal(value)
    .replace(/O/g, "0")
    .replace(/I/g, "1")
    .replace(/S/g, "5")
    .replace(/B/g, "8");
}

/**
 * Pure realtime matcher shared by server SSE alerts and the Find & Flag UI.
 * Matches a detection against a wanted/stolen vehicle flag using plate AND/OR huliya
 * (vehicle type, color, make, model). Every non-empty criterion on the flag must match.
 */
export function matchesFlaggedVehicle(flag: FlaggedVehicle, detection: Detection): boolean {
  if (!flag.isActive) return false;

  const hasPlateRule = Boolean(flag.plateNorm && flag.plateNorm.trim());
  const hasTypeRule = Boolean(flag.vehicleType);
  const hasColorRule = Boolean(flag.color && flag.color.trim());
  const hasMakeRule = Boolean(flag.make && flag.make.trim());
  const hasModelRule = Boolean(flag.model && flag.model.trim());

  if (!hasPlateRule && !hasTypeRule && !hasColorRule && !hasMakeRule && !hasModelRule) {
    return false;
  }

  if (hasPlateRule) {
    if (!detection.hasPlate || !detection.plate) return false;
    const targetNorm = normalizePlateLocal(flag.plateNorm ?? "");
    const detNorm = normalizePlateLocal(detection.plate);
    if (!targetNorm || !detNorm) return false;
    const directMatch = detNorm === targetNorm || detNorm.includes(targetNorm);
    const ocrMatch = ocrFoldPlateLocal(detNorm).includes(ocrFoldPlateLocal(targetNorm));
    if (!directMatch && !ocrMatch) return false;
  }

  if (hasTypeRule && detection.vehicleType !== flag.vehicleType) {
    return false;
  }

  if (hasColorRule) {
    const detColor = (detection.color ?? "").trim().toLowerCase();
    const targetColor = (flag.color ?? "").trim().toLowerCase();
    if (!detColor || detColor !== targetColor) return false;
  }

  const detMakeModel = (detection.make ?? "").trim().toLowerCase();
  if (hasMakeRule) {
    const targetMake = (flag.make ?? "").trim().toLowerCase();
    if (!detMakeModel || !detMakeModel.includes(targetMake)) return false;
  }

  if (hasModelRule) {
    const targetModel = (flag.model ?? "").trim().toLowerCase();
    if (!detMakeModel || !detMakeModel.includes(targetModel)) return false;
  }

  return true;
}

export function formatFlagCriteria(flag: FlaggedVehicle): string[] {
  const parts: string[] = [];
  if (flag.plateNorm) parts.push(`Plate: ${flag.plateNorm}`);
  if (flag.vehicleType) parts.push(`Type: ${flag.vehicleType}`);
  if (flag.color) parts.push(`Color: ${flag.color}`);
  if (flag.make || flag.model) {
    parts.push(`Make/Model: ${[flag.make, flag.model].filter(Boolean).join(" ")}`);
  }
  return parts;
}
