/**
 * The six tones of the message catalogue. Each tone is one accent colour on the container and,
 * for notices, one title icon. `denied` (missing permission, finished) is not `error` (failure,
 * destructive action, call to arms): a successful rejection is `success`.
 */
export const TONES = {
  brand: { color: 0xc5a059, icon: '' },
  success: { color: 0x23a55a, icon: '✅' },
  info: { color: 0x5865f2, icon: 'ℹ️' },
  warning: { color: 0xf0b232, icon: '⚠️' },
  denied: { color: 0x80848e, icon: '🔒' },
  error: { color: 0xf23f43, icon: '❌' },
} as const;

export type Tone = keyof typeof TONES;

/** The tones a notice can take (`brand` is for cards). */
export type NoticeKind = Exclude<Tone, 'brand'>;

/** The glyph that opens the header line, `-# ⚔ {brand} · {area}`. */
export const HEADER_GLYPH = '⚔';
