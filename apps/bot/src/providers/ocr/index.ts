import type { OcrProvider } from './OcrProvider.js';
import { MockOcrProvider } from './MockOcrProvider.js';
import { TesseractOcrProvider } from './TesseractOcrProvider.js';
import { GeminiVisionOcrProvider, OpenAiVisionOcrProvider } from './VisionOcrProviders.js';
import type { BotEnv } from '../../config/env.js';

export function createOcrProvider(env: BotEnv): OcrProvider {
  switch (env.OCR_PROVIDER) {
    case 'openai':
      if (!env.OPENAI_API_KEY) {
        throw new Error('OCR_PROVIDER=openai requires OPENAI_API_KEY.');
      }
      return new OpenAiVisionOcrProvider(env.OPENAI_API_KEY);
    case 'gemini':
      if (!env.GEMINI_API_KEY) {
        throw new Error('OCR_PROVIDER=gemini requires GEMINI_API_KEY.');
      }
      return new GeminiVisionOcrProvider(env.GEMINI_API_KEY);
    case 'mock':
      return new MockOcrProvider();
    case 'tesseract':
    default:
      return new TesseractOcrProvider();
  }
}
