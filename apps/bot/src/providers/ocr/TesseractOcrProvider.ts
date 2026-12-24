import sharp from 'sharp';
import { createWorker } from 'tesseract.js';
import type { ExtractedTeamRow, OcrExtractionResult, OcrProvider } from './OcrProvider.js';

export function parseBgmiScoreboardText(rawText: string): ExtractedTeamRow[] {
  const rows: ExtractedTeamRow[] = [];
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 3);

  for (const line of lines) {
    // Match patterns like: "#1 Team Soul 8", "1. Team Soul 8", "01 TeamSoul 12"
    const match = line.match(
      /^#?(\d{1,2})[.)\s]+([A-Za-z0-9\s._\-|[\]]{2,36}?)\s+(\d{1,2})(?:\s|$)/
    );
    if (!match) continue;

    const placement = Number.parseInt(match[1]!, 10);
    const rawTeamName = match[2]!.trim();
    const finishes = Number.parseInt(match[3]!, 10);

    if (
      Number.isFinite(placement) &&
      placement >= 1 &&
      placement <= 32 &&
      Number.isFinite(finishes) &&
      finishes >= 0 &&
      finishes <= 99 &&
      rawTeamName.length >= 2
    ) {
      rows.push({
        rawTeamName,
        placement,
        finishes,
        rowConfidence: 82,
      });
    }
  }

  return rows;
}

export class TesseractOcrProvider implements OcrProvider {
  public readonly name = 'tesseract';

  public async extractMatchResults(params: {
    imageUrl: string;
    imageBuffer?: Buffer;
    expectedTeams?: string[];
  }): Promise<OcrExtractionResult> {
    let rawBuffer = params.imageBuffer;
    if (!rawBuffer) {
      const response = await fetch(params.imageUrl);
      if (!response.ok) {
        throw new Error(`Failed to fetch screenshot image (${response.status})`);
      }
      rawBuffer = Buffer.from(await response.arrayBuffer());
    }

    // Preprocess with sharp: grayscale + contrast normalization + sharpen for crisp OCR
    const metadata = await sharp(rawBuffer).metadata();
    const targetWidth = metadata.width && metadata.width < 1200 ? 1400 : undefined;

    const processed = await sharp(rawBuffer)
      .resize(targetWidth)
      .grayscale()
      .normalize()
      .sharpen()
      .png()
      .toBuffer();

    const worker = await createWorker('eng');
    try {
      const { data } = await worker.recognize(processed);
      const rows = parseBgmiScoreboardText(data.text);
      const confidence = Math.max(0, Math.min(100, Math.round(data.confidence || 0)));

      const warnings: string[] = [
        'Processed locally via free open-source Tesseract OCR + Sharp preprocessing. Human verification is required to confirm screenshot authenticity.',
      ];
      if (rows.length === 0) {
        warnings.push('No structured rank/team/finish rows matched automatically; manual review required.');
      }

      return {
        provider: this.name,
        overallConfidence: confidence,
        rows: rows.map((r) => ({ ...r, rowConfidence: confidence })),
        rawText: data.text,
        warnings,
      };
    } finally {
      await worker.terminate();
    }
  }
}
