/**
 * Display name rules (contract R12). Pure. Rejected classes are named, never "unassigned" (Cn), so
 * the result does not change with the Unicode data of the Node build.
 */
export const DISPLAY_NAME_MAX_CODE_POINTS = 20;

const BLOCKED_CLASSES = /[\p{Cc}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/u;
const FORMAT = /\p{Cf}/u;
const BLANK_LOOKING = new Set([0x115f, 0x1160, 0x3164, 0xffa0, 0x2800]);
const ZWNJ = 0x200c;
const ZWJ = 0x200d;
const NOT_VISIBLE = /[\p{White_Space}\p{Cf}\p{M}]/u;

/** NFC, then trim leading and trailing White_Space. Call it only after the schema bounded the length. */
export function normalizeDisplayName(input: string): string {
  return input.normalize('NFC').replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
}

/** The stored value, or null when the name breaks a rule. */
export function validDisplayName(input: string): string | null {
  const name = normalizeDisplayName(input);
  const points = [...name];
  if (points.length < 1 || points.length > DISPLAY_NAME_MAX_CODE_POINTS) return null;
  if (BLOCKED_CLASSES.test(name)) return null;
  let visible = false;
  for (const ch of points) {
    const cp = ch.codePointAt(0)!;
    if (BLANK_LOOKING.has(cp)) return null;
    if (FORMAT.test(ch) && cp !== ZWNJ && cp !== ZWJ) return null;
    if (!NOT_VISIBLE.test(ch)) visible = true;
  }
  return visible ? name : null;
}
