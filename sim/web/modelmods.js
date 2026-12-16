// Non-destructive edits applied to the loaded GLB (the file itself is untouched).
// The spindle end mount (bearing block at the far end of the 8 mm rod) overlapped the lead-screw end support, so the whole
// assembly is moved toward the motors and the rod is shortened by the same amount.
export const SPINDLE_END_SHIFT_MM = -22;

// End-Bearing-Mount_4 + its bearing block, bearing, spacer, collars, the four block bolts (98-109) and the three extrusion fasteners (49-51)
export const SPINDLE_END_PARTS = [
  'End-Bearing-Mount_4', 'End-Bearing-Support_13', '6081-Bearing_14', 'Steel-Rod-Bearing-Spacer_26', 'Shaft-Collar (1)_25', 'Shaft-Collar_27',
  'M3_Washer_98', 'M3x18_Bolt_99', 'M3_Hex_Nut_100', 'M3_Washer_101', 'M3x18_Bolt_102', 'M3_Hex_Nut_103',
  'M3_Washer_104', 'M3x18_Bolt_105', 'M3_Hex_Nut_106', 'M3_Washer_107', 'M3x18_Bolt_108', 'M3_Hex_Nut_109',
  '2020_M3_Tnut_51', 'M3_Washer_49', 'M3x12_Bolt_50',
];
const ROD = '8mm-Steel-Rod_24';

/** scene: the loaded glTF scene, sanitize: THREE.PropertyBinding.sanitizeNodeName. Returns the names it could not find. */
export function applySpindleEndShift(scene, sanitize, dx = SPINDLE_END_SHIFT_MM) {
  const get = (n) => scene.getObjectByName(sanitize(n)), missing = [];
  for (const n of SPINDLE_END_PARTS) { const o = get(n); if (o) o.position.x += dx; else missing.push(n); }
  const rod = get(ROD);
  if (rod) {                                   // rod runs x = 106..356 about its node origin: keep the motor end fixed, pull the far end in
    const half = 125, len = 2 * half + dx;
    rod.scale.x = len / (2 * half); rod.position.x += dx / 2;
  } else missing.push(ROD);
  return missing;
}
