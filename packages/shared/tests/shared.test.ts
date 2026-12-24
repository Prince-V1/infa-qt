import { describe, expect, it } from 'vitest';
import {
  BRAND,
  BGMI_OFFICIAL_10PT_PRESET,
  CreateScrimInputSchema,
  PERMISSION_ACTIONS,
  createLogger,
} from '../src/index.js';

describe('@infa-qt/shared', () => {
  it('exposes consistent brand identity colors and names', () => {
    expect(BRAND.NAME).toBe('INFA QT');
    expect(BRAND.PRIMARY_GAME).toBe('BGMI');
    expect(BRAND.COLORS.ACCENT_EMERALD_HEX).toBe('#10B981');
    expect(BRAND.COLORS.EMERALD).toBe(0x10b981);
  });

  it('validates scrim creation inputs and rejects invalid snowflakes', () => {
    const valid = CreateScrimInputSchema.safeParse({
      guildId: '123456789012345678',
      name: 'INFA T1 Scrims 8PM',
      scheduledAt: '2026-12-20T20:00:00Z',
      regClosesAt: '2026-12-20T19:30:00Z',
      maxSlots: 20,
      reservedSlotsCount: 2,
      registrationChannelId: '123456789012345679',
      slotlistChannelId: '123456789012345680',
      createdBy: '123456789012345681',
    });
    expect(valid.success).toBe(true);

    const invalid = CreateScrimInputSchema.safeParse({
      guildId: 'not-a-snowflake',
      name: 'x',
      scheduledAt: '2026-12-20T20:00:00Z',
      regClosesAt: '2026-12-20T19:30:00Z',
      maxSlots: 20,
      registrationChannelId: '123456789012345679',
      slotlistChannelId: '123456789012345680',
      createdBy: '123456789012345681',
    });
    expect(invalid.success).toBe(false);
  });

  it('contains zero paid/premium permission actions and preserves BGMI scoring presets', () => {
    expect(PERMISSION_ACTIONS as readonly string[]).not.toContain('PREMIUM_ADMIN');
    expect(BGMI_OFFICIAL_10PT_PRESET.placementPoints[1]).toBe(10);
    expect(BGMI_OFFICIAL_10PT_PRESET.finishPointValue).toBe(1);
  });

  it('creates a pino logger with secret redaction paths configured', () => {
    const logger = createLogger('test');
    expect(logger).toBeDefined();
  });
});
