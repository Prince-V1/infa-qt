export interface ExtractedTeamRow {
  rawTeamName: string;
  placement: number | null;
  finishes: number | null;
  rowConfidence: number; // 0-100
}

export interface OcrExtractionResult {
  provider: string;
  overallConfidence: number; // 0-100
  rows: ExtractedTeamRow[];
  rawText?: string;
  warnings: string[];
}

export interface OcrProvider {
  readonly name: string;
  extractMatchResults(params: {
    imageUrl: string;
    imageBuffer?: Buffer;
    expectedTeams?: string[];
  }): Promise<OcrExtractionResult>;
}
