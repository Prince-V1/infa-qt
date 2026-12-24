import {
  BGMI_CLASSIC_15PT_PRESET,
  BGMI_OFFICIAL_10PT_PRESET,
  createLogger,
} from '@infa-qt/shared';
import { prisma } from './index.js';

const logger = createLogger('db-seed');

async function main() {
  logger.info('Seeding built-in BGMI scoring presets...');

  const presets = [
    {
      id: 'preset_bgmi_10pt',
      name: BGMI_OFFICIAL_10PT_PRESET.name,
      finishPointValue: BGMI_OFFICIAL_10PT_PRESET.finishPointValue,
      placementPoints: BGMI_OFFICIAL_10PT_PRESET.placementPoints,
      tieBreakers: BGMI_OFFICIAL_10PT_PRESET.tieBreakers,
      isDefault: true,
    },
    {
      id: 'preset_bgmi_15pt',
      name: BGMI_CLASSIC_15PT_PRESET.name,
      finishPointValue: BGMI_CLASSIC_15PT_PRESET.finishPointValue,
      placementPoints: BGMI_CLASSIC_15PT_PRESET.placementPoints,
      tieBreakers: BGMI_CLASSIC_15PT_PRESET.tieBreakers,
      isDefault: false,
    },
  ];

  for (const preset of presets) {
    await prisma.scoringPreset.upsert({
      where: { id: preset.id },
      create: preset,
      update: {
        name: preset.name,
        finishPointValue: preset.finishPointValue,
        placementPoints: preset.placementPoints,
        tieBreakers: preset.tieBreakers,
        isDefault: preset.isDefault,
      },
    });
  }

  logger.info('Seed completed.');
}

main()
  .catch((err) => {
    logger.error({ err }, 'Seed failed');
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
