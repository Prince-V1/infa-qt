import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { prisma, type Prisma, type SocialVerificationStatus } from '@infa-qt/db';
import {
  computeDHashFromGray9x8,
  evaluateSocialVerification,
  hammingDistanceHex,
} from '@infa-qt/shared';
import sharp from 'sharp';
import { createWorker } from 'tesseract.js';
import { withGuildAuth } from '@/lib/apiHandler';
import { checkApiRateLimit } from '@/lib/rateLimit';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  const statusFilter = req.nextUrl.searchParams.get('status') as SocialVerificationStatus | null;

  return withGuildAuth(guildId, async () => {
    const [submissions, allCounts, campaigns, logs] = await Promise.all([
      prisma.verificationSubmission.findMany({
        where: {
          guildId,
          ...(statusFilter && ['PENDING', 'APPROVED', 'REJECTED', 'MANUAL_REVIEW'].includes(statusFilter)
            ? { status: statusFilter }
            : {}),
        },
        include: { campaign: true },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      prisma.verificationSubmission.groupBy({
        by: ['status'],
        where: { guildId },
        _count: { status: true },
      }),
      prisma.verificationCampaign.findMany({ where: { guildId }, orderBy: { createdAt: 'desc' } }),
      prisma.verificationLog.findMany({ where: { guildId }, orderBy: { createdAt: 'desc' }, take: 30 }),
    ]);

    const stats = { total: 0, pending: 0, approved: 0, rejected: 0, manualReview: 0 };
    for (const row of allCounts) {
      stats.total += row._count.status;
      if (row.status === 'PENDING') stats.pending = row._count.status;
      if (row.status === 'APPROVED') stats.approved = row._count.status;
      if (row.status === 'REJECTED') stats.rejected = row._count.status;
      if (row.status === 'MANUAL_REVIEW') stats.manualReview = row._count.status;
    }

    return NextResponse.json({ stats, submissions, campaigns, logs });
  });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async ({ session }) => {
    if (!checkApiRateLimit(`ss-upload:${session.user.id}`, 10, 60_000)) {
      return NextResponse.json({ error: 'Upload rate limit exceeded.' }, { status: 429 });
    }

    const formData = await req.formData();
    const campaignId = String(formData.get('campaignId') ?? '');
    const userId = String(formData.get('userId') ?? session.user.id);
    const file = formData.get('screenshot');

    if (!campaignId || !(file instanceof File)) {
      return NextResponse.json({ error: 'campaignId and screenshot file are required.' }, { status: 400 });
    }
    if (!file.type.startsWith('image/')) {
      return NextResponse.json({ error: 'File must be an image (PNG, JPG, WEBP).' }, { status: 400 });
    }
    if (file.size > 8 * 1024 * 1024) {
      return NextResponse.json({ error: 'Screenshot exceeds 8 MB limit.' }, { status: 400 });
    }

    const campaign = await prisma.verificationCampaign.findFirst({ where: { id: campaignId, guildId } });
    if (!campaign) return NextResponse.json({ error: 'Campaign not found.' }, { status: 404 });

    const buffer = Buffer.from(await file.arrayBuffer());
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    const raw9x8 = await sharp(buffer).grayscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer();
    const perceptualHash = computeDHashFromGray9x8(raw9x8);

    const exactMatch = await prisma.verificationSubmission.findFirst({
      where: { guildId, imageSha256: sha256 },
      select: { id: true },
    });

    const priors = await prisma.verificationSubmission.findMany({
      where: { guildId },
      select: { id: true, perceptualHash: true },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    let closestId: string | null = null;
    let closestDist: number | null = null;
    for (const p of priors) {
      const dist = hammingDistanceHex(perceptualHash, p.perceptualHash);
      if (closestDist === null || dist < closestDist) {
        closestDist = dist;
        closestId = p.id;
      }
    }

    // Free local Tesseract.js OCR
    let ocrText = '';
    let ocrConfidence = 0;
    try {
      const preprocessed = await sharp(buffer)
        .resize({ width: 1200, withoutEnlargement: true })
        .grayscale()
        .normalize()
        .png()
        .toBuffer();
      const worker = await createWorker('eng');
      try {
        const res = await worker.recognize(preprocessed);
        ocrText = res.data.text ?? '';
        ocrConfidence = Math.round((res.data.confidence ?? 0) * 100) / 100;
      } finally {
        await worker.terminate();
      }
    } catch {
      ocrText = '';
      ocrConfidence = 0;
    }

    const evaluation = evaluateSocialVerification({
      platform: campaign.platform,
      targetAccount: campaign.targetAccount,
      requirements: campaign.requirements,
      ocrText,
      ocrConfidence,
      exactDuplicate: Boolean(exactMatch),
      closestSimilarityDistance: exactMatch ? 0 : closestDist,
      rateLimited: false,
    });

    // Store compact base64 thumbnail data URL so preview works in zero-cost self-hosting
    const thumbBuf = await sharp(buffer)
      .resize({ width: 480, withoutEnlargement: true })
      .jpeg({ quality: 75 })
      .toBuffer();
    const imageUrl = `data:image/jpeg;base64,${thumbBuf.toString('base64')}`;

    const submission = await prisma.verificationSubmission.create({
      data: {
        guildId,
        campaignId: campaign.id,
        userId,
        imageUrl,
        imageSha256: sha256,
        perceptualHash,
        ocrText: ocrText.slice(0, 4000),
        checks: { ...evaluation.checks, reasons: evaluation.reasons } as Prisma.InputJsonValue,
        suspiciousScore: evaluation.suspiciousScore,
        similarityMatchId: exactMatch?.id ?? (closestDist !== null && closestDist <= 6 ? closestId : null),
        similarityDistance: exactMatch ? 0 : closestDist,
        status: evaluation.decision as SocialVerificationStatus,
      },
      include: { campaign: true },
    });

    await prisma.verificationLog.create({
      data: {
        guildId,
        campaignId: campaign.id,
        submissionId: submission.id,
        actorId: session.user.id,
        action: `SUBMISSION_${evaluation.decision}`,
        metadata: { suspiciousScore: evaluation.suspiciousScore },
      },
    });

    return NextResponse.json({ submission, evaluation }, { status: 201 });
  });
}
