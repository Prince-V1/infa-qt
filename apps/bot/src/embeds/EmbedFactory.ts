import { EmbedBuilder } from 'discord.js';
import { BRAND } from '@infa-qt/shared';

export type EmbedTone = 'brand' | 'success' | 'warning' | 'danger' | 'neutral';

const TONE_COLOR_MAP: Record<EmbedTone, number> = {
  brand: BRAND.COLORS.EMERALD,
  success: BRAND.COLORS.SUCCESS,
  warning: BRAND.COLORS.WARNING,
  danger: BRAND.COLORS.DANGER,
  neutral: BRAND.COLORS.CHARCOAL,
};

export interface CreateEmbedOptions {
  title: string;
  description?: string;
  tone?: EmbedTone;
  footerSuffix?: string;
  timestamp?: boolean;
  thumbnailUrl?: string;
}

export class EmbedFactory {
  public static create(options: CreateEmbedOptions): EmbedBuilder {
    const embed = new EmbedBuilder()
      .setColor(TONE_COLOR_MAP[options.tone ?? 'brand'])
      .setAuthor({ name: BRAND.NAME })
      .setTitle(options.title);

    if (options.description) {
      embed.setDescription(options.description);
    }

    if (options.thumbnailUrl) {
      embed.setThumbnail(options.thumbnailUrl);
    }

    const footer = options.footerSuffix
      ? `${BRAND.FOOTER_TEXT} • ${options.footerSuffix}`
      : BRAND.FOOTER_TEXT;
    embed.setFooter({ text: footer });

    if (options.timestamp !== false) {
      embed.setTimestamp();
    }

    return embed;
  }

  public static info(title: string, description?: string): EmbedBuilder {
    return this.create({ title, description, tone: 'brand' });
  }

  public static success(title: string, description?: string): EmbedBuilder {
    return this.create({ title, description, tone: 'success' });
  }

  public static warning(title: string, description?: string): EmbedBuilder {
    return this.create({ title, description, tone: 'warning' });
  }

  public static error(title: string, description?: string): EmbedBuilder {
    return this.create({ title, description, tone: 'danger' });
  }
}
