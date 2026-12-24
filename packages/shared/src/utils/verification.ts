/**
 * Pure TypeScript perceptual hashing & verification evaluation helpers.
 */

/**
 * Computes a 64-bit difference hash (dHash) hex string from a 9x8 (72-byte) grayscale pixel array.
 */
export function computeDHashFromGray9x8(pixels: Uint8Array | Buffer): string {
  if (pixels.length < 72) {
    throw new Error(`Expected at least 72 grayscale pixels (9x8), got ${pixels.length}`);
  }
  let bits = '';
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const left = pixels[row * 9 + col] ?? 0;
      const right = pixels[row * 9 + col + 1] ?? 0;
      bits += left > right ? '1' : '0';
    }
  }
  // Convert 64-bit binary string to 16-char lowercase hex
  let hex = '';
  for (let i = 0; i < 64; i += 4) {
    hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  }
  return hex;
}

/**
 * Computes Hamming distance between two equal-length hex hashes (0 = identical).
 */
export function hammingDistanceHex(a: string, b: string): number {
  if (!a || !b || a.length !== b.length) return 64;
  let dist = 0;
  for (let i = 0; i < a.length; i++) {
    const val = parseInt(a[i]!, 16) ^ parseInt(b[i]!, 16);
    if (Number.isNaN(val)) return 64;
    let x = val;
    while (x > 0) {
      dist += x & 1;
      x >>= 1;
    }
  }
  return dist;
}

export interface VerificationEvidenceInput {
  platform: 'INSTAGRAM' | 'YOUTUBE' | 'CUSTOM';
  targetAccount: string;
  requirements?: string | null;
  ocrText: string;
  ocrConfidence: number;
  exactDuplicate: boolean;
  closestSimilarityDistance: number | null; // <= 6 strongly indicates near-duplicate
  rateLimited: boolean;
  aiConfidence?: number | null;
  aiApproved?: boolean | null;
}

export interface VerificationEvaluationResult {
  decision: 'APPROVED' | 'REJECTED' | 'MANUAL_REVIEW';
  suspiciousScore: number; // 0..100
  checks: {
    platformDetected: boolean;
    usernameDetected: boolean;
    evidenceDetected: boolean;
    readable: boolean;
    exactDuplicate: boolean;
    nearDuplicate: boolean;
    rateLimited: boolean;
    ocrConfidence: number;
    aiApproved: boolean | null;
    aiConfidence: number | null;
    similarityDistance: number | null;
  };
  reasons: string[];
}

export function evaluateSocialVerification(input: VerificationEvidenceInput): VerificationEvaluationResult {
  const text = input.ocrText.toLowerCase();
  const normalizedTarget = input.targetAccount.toLowerCase().replace(/^@/, '').trim();
  const reasons: string[] = [];

  const platformKeywords: Record<string, string[]> = {
    INSTAGRAM: ['following', 'followers', 'posts', 'instagram', 'message', 'follow'],
    YOUTUBE: ['subscribed', 'subscribe', 'subscribers', 'videos', 'youtube', 'channel', 'shorts'],
    CUSTOM: [],
  };

  const evidenceKeywords: Record<string, string[]> = {
    INSTAGRAM: ['following', 'requested'],
    YOUTUBE: ['subscribed'],
    CUSTOM: [],
  };

  const pKeys = platformKeywords[input.platform] ?? [];
  const eKeys = evidenceKeywords[input.platform] ?? [];

  const platformDetected =
    input.platform === 'CUSTOM'
      ? text.trim().length > 0
      : pKeys.some((kw) => text.includes(kw));

  const usernameDetected =
    normalizedTarget.length > 0 &&
    (text.includes(normalizedTarget) ||
      text.replace(/[^a-z0-9]/g, '').includes(normalizedTarget.replace(/[^a-z0-9]/g, '')));

  let evidenceDetected = false;
  if (input.platform === 'CUSTOM') {
    const reqTokens = (input.requirements ?? '')
      .toLowerCase()
      .split(/[\s,;]+/)
      .filter((t) => t.length >= 3);
    evidenceDetected = reqTokens.length === 0 ? text.trim().length >= 8 : reqTokens.some((t) => text.includes(t));
  } else {
    evidenceDetected = eKeys.some((kw) => text.includes(kw));
  }

  const readable = input.ocrConfidence >= 45 && text.trim().length >= 6;
  const nearDuplicate =
    !input.exactDuplicate &&
    input.closestSimilarityDistance !== null &&
    input.closestSimilarityDistance <= 6;

  let suspiciousScore = 0;
  if (input.exactDuplicate) {
    suspiciousScore += 75;
    reasons.push('Exact duplicate screenshot detected (SHA-256 match).');
  }
  if (nearDuplicate) {
    suspiciousScore += 55;
    reasons.push(`Near-duplicate image detected (dHash distance ${input.closestSimilarityDistance}).`);
  }
  if (input.rateLimited) {
    suspiciousScore += 40;
    reasons.push('Submission rate limit exceeded.');
  }
  if (!readable) {
    suspiciousScore += 25;
    reasons.push('Screenshot OCR readability is low.');
  }
  if (!platformDetected) {
    suspiciousScore += 20;
    reasons.push(`Expected platform indicators for ${input.platform} were not detected.`);
  }
  if (!usernameDetected) {
    suspiciousScore += 25;
    reasons.push(`Target account "${input.targetAccount}" was not clearly found in OCR output.`);
  }
  if (!evidenceDetected) {
    suspiciousScore += 25;
    reasons.push(`Required follow/subscribe/proof evidence for ${input.platform} was not detected.`);
  }
  if (input.aiApproved === false) {
    suspiciousScore += 35;
    reasons.push('Optional AI Vision analysis flagged screenshot as insufficient.');
  }

  suspiciousScore = Math.min(100, suspiciousScore);

  let decision: 'APPROVED' | 'REJECTED' | 'MANUAL_REVIEW';
  if (input.exactDuplicate || input.rateLimited) {
    decision = 'REJECTED';
  } else if (nearDuplicate) {
    decision = 'MANUAL_REVIEW';
  } else if (
    platformDetected &&
    usernameDetected &&
    evidenceDetected &&
    readable &&
    input.ocrConfidence >= 60 &&
    suspiciousScore < 20 &&
    input.aiApproved !== false
  ) {
    // Note: screenshots are evidence and cannot conclusively prove current status,
    // so borderline cases route to MANUAL_REVIEW.
    decision = 'APPROVED';
    reasons.push('OCR evidence matched platform, target account, and required status.');
  } else if (!readable || suspiciousScore >= 60) {
    decision = 'MANUAL_REVIEW';
    reasons.push('Routed to manual review due to uncertainty or risk flags.');
  } else {
    decision = 'MANUAL_REVIEW';
    reasons.push('Partial evidence detected; moderator review required.');
  }

  return {
    decision,
    suspiciousScore,
    checks: {
      platformDetected,
      usernameDetected,
      evidenceDetected,
      readable,
      exactDuplicate: input.exactDuplicate,
      nearDuplicate,
      rateLimited: input.rateLimited,
      ocrConfidence: input.ocrConfidence,
      aiApproved: input.aiApproved ?? null,
      aiConfidence: input.aiConfidence ?? null,
      similarityDistance: input.closestSimilarityDistance,
    },
    reasons,
  };
}
