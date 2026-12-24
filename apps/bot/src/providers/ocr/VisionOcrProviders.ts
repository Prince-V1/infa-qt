import type { OcrExtractionResult, OcrProvider } from './OcrProvider.js';

const SYSTEM_PROMPT =
  'You extract BGMI (Battlegrounds Mobile India) match result scoreboards from screenshots. ' +
  'Return strictly JSON: {"overallConfidence": number (0-100), "warnings": string[], "rows": [{"rawTeamName": string, "placement": number|null, "finishes": number|null, "rowConfidence": number (0-100)}]}. ' +
  'If any text is blurry or unreadable, set placement/finishes to null and lower rowConfidence.';

export class OpenAiVisionOcrProvider implements OcrProvider {
  public readonly name = 'openai';

  constructor(private readonly apiKey: string) {}

  public async extractMatchResults(params: {
    imageUrl: string;
    expectedTeams?: string[];
  }): Promise<OcrExtractionResult> {
    const hint = params.expectedTeams?.length
      ? `Expected registered teams include: ${params.expectedTeams.slice(0, 25).join(', ')}.`
      : '';

    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        response_format: { type: 'json_object' },
        temperature: 0,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          {
            role: 'user',
            content: [
              { type: 'text', text: `Extract all visible team standings from this BGMI scoreboard. ${hint}` },
              { type: 'image_url', image_url: { url: params.imageUrl } },
            ],
          },
        ],
      }),
    });

    if (!res.ok) {
      throw new Error(`OpenAI Vision API error: ${res.status} ${res.statusText}`);
    }

    const payload = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = payload.choices?.[0]?.message?.content ?? '{}';
    const parsed = JSON.parse(content) as Partial<OcrExtractionResult>;

    return {
      provider: this.name,
      overallConfidence: Number(parsed.overallConfidence ?? 50),
      rows: Array.isArray(parsed.rows) ? parsed.rows : [],
      warnings: Array.isArray(parsed.warnings) ? parsed.warnings : [],
    };
  }
}

export class GeminiVisionOcrProvider implements OcrProvider {
  public readonly name = 'gemini';

  constructor(private readonly apiKey: string) {}

  public async extractMatchResults(params: {
    imageUrl: string;
    imageBuffer?: Buffer;
    expectedTeams?: string[];
  }): Promise<OcrExtractionResult> {
    let base64Data: string;
    let mimeType = 'image/png';

    if (params.imageBuffer) {
      base64Data = params.imageBuffer.toString('base64');
    } else {
      const imgRes = await fetch(params.imageUrl);
      if (!imgRes.ok) {
        throw new Error(`Failed to fetch screenshot image: ${imgRes.status}`);
      }
      mimeType = imgRes.headers.get('content-type') ?? 'image/png';
      const arrBuf = await imgRes.arrayBuffer();
      base64Data = Buffer.from(arrBuf).toString('base64');
    }

    const hint = params.expectedTeams?.length
      ? `Registered teams: ${params.expectedTeams.slice(0, 25).join(', ')}.`
      : '';

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(this.apiKey)}`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: `${SYSTEM_PROMPT}\n${hint}` },
              { inline_data: { mime_type: mimeType, data: base64Data } },
            ],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0,
        },
      }),
    });

    if (!res.ok) {
      throw new Error(`Gemini Vision API error: ${res.status} ${res.statusText}`);
    }

    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';
    const parsed = JSON.parse(text) as Partial<OcrExtractionResult>;

    return {
      provider: this.name,
      overallConfidence: Number(parsed.overallConfidence ?? 50),
      rows: Array.isArray(parsed.rows) ? parsed.rows : [],
      warnings: Array.isArray(parsed.warnings) ? parsed.warnings : [],
    };
  }
}
