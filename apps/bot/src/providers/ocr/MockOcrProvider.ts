import type { ExtractedTeamRow, OcrExtractionResult, OcrProvider } from './OcrProvider.js';

/**
 * Deterministic OCR provider for offline testing and fallback parsing.
 * Supports embedding structured JSON payloads in test URLs (#mock=...) or returning realistic sample extraction.
 */
export class MockOcrProvider implements OcrProvider {
  public readonly name = 'mock';

  public async extractMatchResults(params: {
    imageUrl: string;
    imageBuffer?: Buffer;
    expectedTeams?: string[];
  }): Promise<OcrExtractionResult> {
    const hashIdx = params.imageUrl.indexOf('#mock=');
    if (hashIdx !== -1) {
      const encoded = params.imageUrl.slice(hashIdx + 6);
      const decoded = JSON.parse(decodeURIComponent(encoded)) as {
        rows?: ExtractedTeamRow[];
        overallConfidence?: number;
        warnings?: string[];
      };
      return {
        provider: this.name,
        overallConfidence: decoded.overallConfidence ?? 88,
        rows: decoded.rows ?? [],
        warnings: decoded.warnings ?? [],
      };
    }

    const teams = params.expectedTeams?.slice(0, 4) ?? ['Team Alpha', 'Team Bravo'];
    const rows: ExtractedTeamRow[] = teams.map((name, idx) => ({
      rawTeamName: name,
      placement: idx + 1,
      finishes: Math.max(0, 8 - idx * 2),
      rowConfidence: 85,
    }));

    return {
      provider: this.name,
      overallConfidence: 85,
      rows,
      warnings: ['Executed in mock OCR mode; manual moderator verification required.'],
    };
  }
}
