export const BRAND = {
  NAME: 'INFA QT',
  TAGLINE: 'BGMI Competitive Esports Operations',
  PRIMARY_GAME: 'BGMI',
  VERSION: '2.0.0',
  COLORS: {
    // Black, dark charcoal, very dark grey, white, neutral grey, subtle emerald green
    BACKGROUND_HEX: '#09090B',
    CHARCOAL_HEX: '#111113',
    SURFACE_HEX: '#141416',
    BORDER_HEX: '#242428',
    TEXT_PRIMARY_HEX: '#FAFAFA',
    TEXT_MUTED_HEX: '#A1A1AA',
    ACCENT_EMERALD_HEX: '#10B981',
    ACCENT_EMERALD_HOVER_HEX: '#059669',
    // Discord integer colors
    EMERALD: 0x10b981,
    BLACK: 0x09090b,
    CHARCOAL: 0x111113,
    WHITE: 0xfafafa,
    SUCCESS: 0x10b981,
    WARNING: 0xf59e0b,
    DANGER: 0xef4444,
    INFO: 0x71717a,
    // Backward-compatible alias pointing to emerald accent
    ORANGE: 0x10b981,
    ACCENT_ORANGE_HEX: '#10B981',
  },
  FOOTER_TEXT: 'INFA QT • Esports Management',
} as const;
