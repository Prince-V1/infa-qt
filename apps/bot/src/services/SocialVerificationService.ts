import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient, SocialVerificationStatus, VerificationPlatform } from '@infa-qt/db';
import {
  computeDHashFromGray9x8,
  CreateVerificationCampaignSchema,
  evaluateSocialVerification,
  hammingDistanceHex,
  NotFoundError,
  ValidationError,
} from '@infa-qt/shared';
import sharp from 'sharp';
import { createWorker } from 'tesseract.js';

export interface SocialOcrExtractor {
  extractText(imageBuffer: Buffer): Promise<{ text: string; confidence: number }>;
}

export class LocalTesseractExtractor implements SocialOcrExtractor {
  public async extractText(imageBuffer: Buffer): Promise<{ text: string; confidence: number }> {
    const preprocessed = await sharp(imageBuffer)
      .resize({ width: 1200, withoutEnlargement: true })
      .grayscale()
      .normalize()
      .png()
      .toBuffer();

    const worker = await createWorker('eng');
    try {
      const result = await worker.recognize(preprocessed);
      return {
        text: result.data.text ?? '',
        confidence: Math.round((result.data.confidence ?? 0) * 100) / 100,
      };
    } finally {
      await worker.terminate();
    }
  }
}

export async function computeImageHashes(buffer: Buffer): Promise<{
  sha256: string;
  perceptualHash: string;
}> {
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  const raw9x8 = await sharp(buffer)
    .grayscale()
    .resize(9, 8, { fit: 'fill' })
    .raw()
    .toBuffer();
  const perceptualHash = computeDHashFromGray9x8(raw9x8);
  return { sha256, perceptualHash };
}

export class SocialVerificationService {
  private readonly extractor: SocialOcrExtractor;
  private readonly aiVisionApiKey?: string;

  constructor(
    private readonly db: PrismaClient,
    options?: { extractor?: SocialOcrExtractor; aiVisionApiKey?: string }
  ) {
    this.extractor = options?.extractor ?? new LocalTesseractExtractor();
    this.aiVisionApiKey = options?.aiVisionApiKey;
  }

  public async createCampaign(guildId: string, actorId: string, rawInput: unknown) {
    const parsed = CreateVerificationCampaignSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ValidationError(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    }
    const campaign = await this.db.verificationCampaign.create({
      data: {
        guildId,
        name: parsed.data.name,
        platform: parsed.data.platform as VerificationPlatform,
        targetAccount: parsed.data.targetAccount,
        requirements: parsed.data.requirements,
        rewardRoleId: parsed.data.rewardRoleId,
        channelId: parsed.data.channelId,
        minConfidence: parsed.data.minConfidence,
        active: parsed.data.active,
        createdBy: actorId,
      },
    });
    await this.db.verificationLog.create({
      data: {
        guildId,
        campaignId: campaign.id,
        actorId,
        action: 'CAMPAIGN_CREATED',
        metadata: { name: campaign.name, platform: campaign.platform, targetAccount: campaign.targetAccount },
      },
    });
    return campaign;
  }

  public async listCampaigns(guildId: string) {
    return this.db.verificationCampaign.findMany({
      where: { guildId },
      orderBy: { createdAt: 'desc' },
      include: { _count: { select: { submissions: true } } },
    });
  }

  public async submitScreenshot(params: {
    guildId: string;
    campaignId: string;
    userId: string;
    imageUrl: string;
    imageBuffer: Buffer;
    contentType?: string;
    maxSubmissionsPerHour?: number;
  }) {
    const MAX_BYTES = 10 * 1024 * 1024;
    if (params.imageBuffer.length === 0 || params.imageBuffer.length > MAX_BYTES) {
      throw new ValidationError('Screenshot file must be non-empty and under 10 MB.');
    }

    const campaign = await this.db.verificationCampaign.findFirst({
      where: { id: params.campaignId, guildId: params.guildId },
    });
    if (!campaign) throw new NotFoundError('Verification campaign not found.');
    if (!campaign.active) throw new ValidationError('This verification campaign is currently paused.');

    // Validate image decodability and compute exact + perceptual hashes
    const { sha256, perceptualHash } = await computeImageHashes(params.imageBuffer);

    // Rate limit check per user/campaign
    const hourAgo = new Date(Date.now() - 60 * 60_000);
    const recentCount = await this.db.verificationSubmission.count({
      where: {
        guildId: params.guildId,
        userId: params.userId,
        createdAt: { gte: hourAgo },
      },
    });
    const rateLimited = recentCount >= (params.maxSubmissionsPerHour ?? 5);

    // Exact duplicate SHA-256 check
    const exactMatch = await this.db.verificationSubmission.findFirst({
      where: { guildId: params.guildId, imageSha256: sha256 },
      select: { id: true },
    });

    // Perceptual similarity check across prior submissions in this guild
    const priorHashes = await this.db.verificationSubmission.findMany({
      where: { guildId: params.guildId },
      select: { id: true, perceptualHash: true },
      orderBy: { createdAt: 'desc' },
      take: 250,
    });

    let closestId: string | null = null;
    let closestDist: number | null = null;
    for (const prev of priorHashes) {
      const dist = hammingDistanceHex(perceptualHash, prev.perceptualHash);
      if (closestDist === null || dist < closestDist) {
        closestDist = dist;
        closestId = prev.id;
      }
    }

    // OCR extraction (free local Tesseract.js or injected extractor)
    const ocr = await this.extractor.extractText(params.imageBuffer);

    // Optional AI Vision API analysis (never mandatory)
    let aiAnalysis: { provider: string; approved: boolean; confidence: number; summary: string } | null = null;
    if (this.aiVisionApiKey) {
      try {
        aiAnalysis = await this.runOptionalAiVision(
          params.imageBuffer,
          campaign.platform,
          campaign.targetAccount,
          campaign.requirements ?? ''
        );
      } catch {
        aiAnalysis = null;
      }
    }

    const evalResult = evaluateSocialVerification({
      platform: campaign.platform,
      targetAccount: campaign.targetAccount,
      requirements: campaign.requirements,
      ocrText: ocr.text,
      ocrConfidence: ocr.confidence,
      exactDuplicate: Boolean(exactMatch),
      closestSimilarityDistance: exactMatch ? 0 : closestDist,
      rateLimited,
      aiApproved: aiAnalysis?.approved ?? null,
      aiConfidence: aiAnalysis?.confidence ?? null,
    });

    const submission = await this.db.verificationSubmission.create({
      data: {
        guildId: params.guildId,
        campaignId: campaign.id,
        userId: params.userId,
        imageUrl: params.imageUrl,
        imageSha256: sha256,
        perceptualHash,
        ocrText: ocr.text.slice(0, 4000),
        aiAnalysis: (aiAnalysis ?? undefined) as Prisma.InputJsonValue | undefined,
        checks: {
          ...evalResult.checks,
          reasons: evalResult.reasons,
        } as Prisma.InputJsonValue,
        suspiciousScore: evalResult.suspiciousScore,
        similarityMatchId: exactMatch?.id ?? (closestDist !== null && closestDist <= 6 ? closestId : null),
        similarityDistance: exactMatch ? 0 : closestDist,
        status: evalResult.decision as SocialVerificationStatus,
      },
    });

    await this.db.verificationLog.create({
      data: {
        guildId: params.guildId,
        campaignId: campaign.id,
        submissionId: submission.id,
        actorId: params.userId,
        action: `SUBMISSION_${evalResult.decision}`,
        metadata: { suspiciousScore: evalResult.suspiciousScore, reasons: evalResult.reasons },
      },
    });

    return { submission, campaign, evaluation: evalResult };
  }

  public async reviewSubmission(params: {
    guildId: string;
    submissionId: string;
    status: 'APPROVED' | 'REJECTED';
    reviewerId: string;
    reviewNote?: string;
    roleAssigned?: boolean;
    roleError?: string;
  }) {
    const existing = await this.db.verificationSubmission.findFirst({
      where: { id: params.submissionId, guildId: params.guildId },
      include: { campaign: true },
    });
    if (!existing) throw new NotFoundError('Verification submission not found.');

    const updated = await this.db.verificationSubmission.update({
      where: { id: existing.id },
      data: {
        status: params.status,
        reviewerId: params.reviewerId,
        reviewNote: params.reviewNote ?? null,
        reviewedAt: new Date(),
        ...(params.roleAssigned !== undefined ? { roleAssigned: params.roleAssigned } : {}),
        ...(params.roleError !== undefined ? { roleError: params.roleError } : {}),
      },
      include: { campaign: true },
    });

    await this.db.verificationLog.create({
      data: {
        guildId: params.guildId,
        submissionId: existing.id,
        campaignId: existing.campaignId,
        actorId: params.reviewerId,
        action: `REVIEW_${params.status}`,
        metadata: { reviewNote: params.reviewNote ?? null, roleAssigned: updated.roleAssigned },
      },
    });

    return updated;
  }

  private async runOptionalAiVision(
    imageBuffer: Buffer,
    platform: string,
    targetAccount: string,
    requirements: string
  ): Promise<{ provider: string; approved: boolean; confidence: number; summary: string } | null> {
    if (!this.aiVisionApiKey) return null;
    const base64 = imageBuffer.toString('base64');
    const prompt = `Analyze this screenshot as evidence for ${platform} account "${targetAccount}". Requirements: ${requirements || 'follow/subscribe status visible'}. Respond ONLY with JSON: {"approved": boolean, "confidence": 0-100, "summary": string}.`;

    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.aiVisionApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'image_url', image_url: { url: `data:image/png;base64,${base64}` } },
            ],
          },
        ],
        max_tokens: 180,
      }),
    });

    if (!res.ok) return null;
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const content = data.choices?.[0]?.message?.content;
    if (!content) return null;
    const parsed = JSON.parse(content) as { approved?: boolean; confidence?: number; summary?: string };
    return {
      provider: 'openai',
      approved: Boolean(parsed.approved),
      confidence: Number(parsed.confidence ?? 0),
      summary: String(parsed.summary ?? ''),
    };
  }
}
