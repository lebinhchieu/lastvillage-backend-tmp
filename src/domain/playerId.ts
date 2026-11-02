/** The only place the player-facing ID format lives (OP-6): `LV-` and the number, zero-padded to 6 digits. */
export function formatPlayerId(playerNumber: number): string {
  return `LV-${String(playerNumber).padStart(6, '0')}`;
}
