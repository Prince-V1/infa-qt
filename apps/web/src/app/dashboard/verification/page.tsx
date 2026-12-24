'use client';

import { useCallback, useEffect, useState } from 'react';
import { Check, Plus, RefreshCw, Trash2, Upload, X } from 'lucide-react';
import { useDashboard } from '@/components/DashboardProvider';

interface Campaign {
  id: string;
  name: string;
  platform: 'INSTAGRAM' | 'YOUTUBE' | 'CUSTOM';
  targetAccount: string;
  requirements: string | null;
  rewardRoleId: string;
  active: boolean;
}

interface Submission {
  id: string;
  userId: string;
  imageUrl: string;
  imageSha256: string;
  perceptualHash: string;
  ocrText: string | null;
  checks: {
    platformDetected?: boolean;
    usernameDetected?: boolean;
    evidenceDetected?: boolean;
    readable?: boolean;
    exactDuplicate?: boolean;
    nearDuplicate?: boolean;
    reasons?: string[];
  };
  suspiciousScore: number;
  similarityDistance: number | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'MANUAL_REVIEW';
  roleAssigned: boolean;
  roleError: string | null;
  reviewNote: string | null;
  createdAt: string;
  campaign: Campaign;
}

export default function VerificationPage() {
  const { selectedGuildId } = useDashboard();
  const [stats, setStats] = useState({ total: 0, pending: 0, approved: 0, rejected: 0, manualReview: 0 });
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // New campaign state
  const [name, setName] = useState('');
  const [platform, setPlatform] = useState<'INSTAGRAM' | 'YOUTUBE' | 'CUSTOM'>('INSTAGRAM');
  const [targetAccount, setTargetAccount] = useState('');
  const [rewardRoleId, setRewardRoleId] = useState('');
  const [requirements, setRequirements] = useState('');

  // Upload test submission
  const [uploadCampaignId, setUploadCampaignId] = useState('');
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);

  const load = useCallback(async () => {
    if (!selectedGuildId) return;
    const qs = statusFilter !== 'ALL' ? `?status=${statusFilter}` : '';
    const res = await fetch(`/api/guilds/${selectedGuildId}/verification/submissions${qs}`);
    if (!res.ok) return;
    const data = (await res.json()) as {
      stats: typeof stats;
      campaigns: Campaign[];
      submissions: Submission[];
    };
    setStats(data.stats);
    setCampaigns(data.campaigns);
    setSubmissions(data.submissions);
    if (!uploadCampaignId && data.campaigns[0]) setUploadCampaignId(data.campaigns[0].id);
  }, [selectedGuildId, statusFilter, uploadCampaignId]);

  useEffect(() => {
    void load();
  }, [load]);

  const createCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGuildId) return;
    setMsg(null);
    const res = await fetch(`/api/guilds/${selectedGuildId}/verification/campaigns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, platform, targetAccount, rewardRoleId, requirements: requirements || undefined }),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      setMsg({ type: 'err', text: data.error ?? 'Failed to create campaign.' });
    } else {
      setMsg({ type: 'ok', text: 'Verification campaign created.' });
      setName('');
      setTargetAccount('');
      setRewardRoleId('');
      setRequirements('');
      await load();
    }
  };

  const reviewSubmission = async (id: string, status: 'APPROVED' | 'REJECTED') => {
    if (!selectedGuildId) return;
    setMsg(null);
    const res = await fetch(`/api/guilds/${selectedGuildId}/verification/submissions/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      setMsg({ type: 'err', text: data.error ?? 'Failed to update submission.' });
    } else {
      setMsg({ type: 'ok', text: `Submission marked ${status}.` });
      await load();
    }
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGuildId || !uploadCampaignId || !uploadFile) return;
    setUploading(true);
    setMsg(null);
    try {
      const fd = new FormData();
      fd.set('campaignId', uploadCampaignId);
      fd.set('screenshot', uploadFile);
      const res = await fetch(`/api/guilds/${selectedGuildId}/verification/submissions`, {
        method: 'POST',
        body: fd,
      });
      const data = (await res.json()) as { error?: string; evaluation?: { decision: string } };
      if (!res.ok) {
        setMsg({ type: 'err', text: data.error ?? 'Upload failed.' });
      } else {
        setMsg({ type: 'ok', text: `Processed screenshot — Decision: ${data.evaluation?.decision}.` });
        setUploadFile(null);
        await load();
      }
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">SS Screenshot Verification</h1>
          <p className="text-sm text-[#A1A1AA]">
            Tesseract OCR, SHA-256 duplicate checks, perceptual dHash similarity, and optional AI Vision.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 rounded-md border border-[#242428] bg-[#141416] px-3 py-2 text-xs text-[#A1A1AA] hover:text-white self-start"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {msg && (
        <div
          className={`rounded-md border px-4 py-2.5 text-sm ${
            msg.type === 'ok'
              ? 'border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]'
              : 'border-red-500/40 bg-red-500/10 text-red-300'
          }`}
        >
          {msg.text}
        </div>
      )}

      {/* Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        {[
          { label: 'Total', value: stats.total, color: 'text-[#FAFAFA]' },
          { label: 'Pending', value: stats.pending, color: 'text-[#A1A1AA]' },
          { label: 'Manual Review', value: stats.manualReview, color: 'text-amber-400' },
          { label: 'Approved', value: stats.approved, color: 'text-[#10B981]' },
          { label: 'Rejected', value: stats.rejected, color: 'text-red-400' },
        ].map((s) => (
          <div key={s.label} className="rounded-md border border-[#242428] bg-[#111113] p-4">
            <div className="text-[11px] font-mono uppercase text-[#71717A]">{s.label}</div>
            <div className={`mt-1 text-2xl font-semibold tabular-nums ${s.color}`}>{s.value}</div>
          </div>
        ))}
      </div>

      {/* Create Campaign + Submit Screenshot */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form onSubmit={createCampaign} className="rounded-lg border border-[#242428] bg-[#111113] p-4 space-y-3">
          <h2 className="text-sm font-semibold">Create Verification Campaign</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Campaign name"
              required
              className="rounded-md border border-[#242428] bg-[#141416] px-3 py-2 text-sm focus:border-[#10B981] focus:outline-none"
            />
            <select
              value={platform}
              onChange={(e) => setPlatform(e.target.value as 'INSTAGRAM' | 'YOUTUBE' | 'CUSTOM')}
              className="rounded-md border border-[#242428] bg-[#141416] px-3 py-2 text-sm focus:border-[#10B981] focus:outline-none"
            >
              <option value="INSTAGRAM">Instagram Follow</option>
              <option value="YOUTUBE">YouTube Subscribe</option>
              <option value="CUSTOM">Custom Screenshot</option>
            </select>
            <input
              value={targetAccount}
              onChange={(e) => setTargetAccount(e.target.value)}
              placeholder="Target account / @handle"
              required
              className="rounded-md border border-[#242428] bg-[#141416] px-3 py-2 text-sm focus:border-[#10B981] focus:outline-none"
            />
            <input
              value={rewardRoleId}
              onChange={(e) => setRewardRoleId(e.target.value)}
              placeholder="Reward Discord Role ID"
              required
              className="rounded-md border border-[#242428] bg-[#141416] px-3 py-2 text-sm font-mono focus:border-[#10B981] focus:outline-none"
            />
          </div>
          <input
            value={requirements}
            onChange={(e) => setRequirements(e.target.value)}
            placeholder="Optional evidence requirements"
            className="w-full rounded-md border border-[#242428] bg-[#141416] px-3 py-2 text-sm focus:border-[#10B981] focus:outline-none"
          />
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 rounded-md bg-[#10B981] px-4 py-2 text-xs font-medium text-[#09090B] hover:bg-[#059669]"
          >
            <Plus className="h-3.5 w-3.5" /> Create Campaign
          </button>
        </form>

        <form onSubmit={handleUpload} className="rounded-lg border border-[#242428] bg-[#111113] p-4 space-y-3">
          <h2 className="text-sm font-semibold">Process Screenshot Submission</h2>
          <select
            value={uploadCampaignId}
            onChange={(e) => setUploadCampaignId(e.target.value)}
            className="w-full rounded-md border border-[#242428] bg-[#141416] px-3 py-2 text-sm focus:border-[#10B981] focus:outline-none"
          >
            {campaigns.length === 0 ? (
              <option value="">Create a campaign first</option>
            ) : (
              campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.platform} — {c.targetAccount})
                </option>
              ))
            )}
          </select>
          <input
            type="file"
            accept="image/*"
            onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
            className="w-full text-xs text-[#A1A1AA] file:mr-3 file:rounded file:border file:border-[#242428] file:bg-[#141416] file:px-3 file:py-1.5 file:text-xs file:text-[#FAFAFA]"
          />
          <button
            type="submit"
            disabled={!uploadCampaignId || !uploadFile || uploading}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#242428] bg-[#141416] px-4 py-2 text-xs text-[#FAFAFA] hover:border-[#10B981] disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5 text-[#10B981]" />
            {uploading ? 'Running OCR & Hash Checks...' : 'Upload & Verify'}
          </button>
          <p className="text-[11px] text-[#71717A]">
            Screenshots are treated as evidence and cannot conclusively prove current platform follow status.
          </p>
        </form>
      </div>

      {/* Campaigns List */}
      {campaigns.length > 0 && (
        <div className="rounded-lg border border-[#242428] bg-[#111113] p-4">
          <h2 className="text-sm font-semibold mb-3">Active Campaigns</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {campaigns.map((c) => (
              <div key={c.id} className="rounded-md border border-[#242428] bg-[#141416] p-3 text-xs space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-sm truncate">{c.name}</span>
                  <span className="font-mono text-[10px] text-[#10B981]">{c.platform}</span>
                </div>
                <div className="text-[#A1A1AA]">Target: {c.targetAccount}</div>
                <div className="font-mono text-[#71717A] text-[10px]">Role: {c.rewardRoleId}</div>
                <div className="pt-1 flex items-center justify-between">
                  <span className="font-mono text-[10px] text-[#71717A]">ID: {c.id}</span>
                  <button
                    type="button"
                    onClick={async () => {
                      await fetch(`/api/guilds/${selectedGuildId}/verification/campaigns?id=${c.id}`, {
                        method: 'DELETE',
                      });
                      await load();
                    }}
                    className="text-red-400 hover:text-red-300"
                    title="Delete campaign"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Submissions Review Queue */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Submissions Review Queue</h2>
          <div className="flex gap-1.5">
            {['ALL', 'MANUAL_REVIEW', 'PENDING', 'APPROVED', 'REJECTED'].map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-2.5 py-1 rounded text-[11px] font-mono border ${
                  statusFilter === st
                    ? 'border-[#10B981] bg-[#10B981]/10 text-[#10B981]'
                    : 'border-[#242428] bg-[#111113] text-[#A1A1AA]'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        {submissions.length === 0 ? (
          <div className="rounded-lg border border-[#242428] bg-[#111113] p-8 text-center text-sm text-[#71717A]">
            No verification submissions found.
          </div>
        ) : (
          <div className="space-y-3">
            {submissions.map((sub) => (
              <div
                key={sub.id}
                className="rounded-lg border border-[#242428] bg-[#111113] p-4 grid grid-cols-1 md:grid-cols-[180px_1fr] gap-4"
              >
                <div className="rounded border border-[#242428] bg-[#09090B] overflow-hidden flex items-center justify-center max-h-48">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={sub.imageUrl} alt="Submission preview" className="object-contain max-h-48 w-full" />
                </div>

                <div className="space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-semibold text-sm text-[#FAFAFA]">{sub.campaign.name}</span>
                      <span className="ml-2 font-mono text-[#71717A]">User: {sub.userId}</span>
                    </div>
                    <span
                      className={`font-mono text-[11px] px-2 py-0.5 rounded border ${
                        sub.status === 'APPROVED'
                          ? 'border-[#10B981]/40 text-[#10B981]'
                          : sub.status === 'REJECTED'
                            ? 'border-red-500/40 text-red-400'
                            : 'border-amber-500/40 text-amber-400'
                      }`}
                    >
                      {sub.status}
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-2 font-mono text-[10px] text-[#A1A1AA]">
                    <span>Suspicious: {sub.suspiciousScore}%</span>
                    <span>dHash: {sub.perceptualHash}</span>
                    {sub.similarityDistance !== null && (
                      <span>Nearest Dist: {sub.similarityDistance}</span>
                    )}
                    {sub.checks.exactDuplicate && <span className="text-red-400">EXACT DUPLICATE</span>}
                    {sub.checks.nearDuplicate && <span className="text-amber-400">NEAR DUPLICATE</span>}
                    {sub.roleAssigned && <span className="text-[#10B981]">ROLE GRANTED</span>}
                    {sub.roleError && <span className="text-red-400">{sub.roleError}</span>}
                  </div>

                  {sub.ocrText && (
                    <pre className="rounded border border-[#242428] bg-[#141416] p-2 max-h-24 overflow-y-auto text-[11px] text-[#A1A1AA] whitespace-pre-wrap">
                      {sub.ocrText}
                    </pre>
                  )}

                  {sub.checks.reasons && sub.checks.reasons.length > 0 && (
                    <ul className="list-disc pl-4 text-[#A1A1AA] space-y-0.5">
                      {sub.checks.reasons.map((r, i) => (
                        <li key={i}>{r}</li>
                      ))}
                    </ul>
                  )}

                  <div className="flex items-center gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => void reviewSubmission(sub.id, 'APPROVED')}
                      className="inline-flex items-center gap-1 rounded bg-[#10B981] px-3 py-1.5 font-medium text-[#09090B] hover:bg-[#059669]"
                    >
                      <Check className="h-3.5 w-3.5" /> Approve
                    </button>
                    <button
                      type="button"
                      onClick={() => void reviewSubmission(sub.id, 'REJECTED')}
                      className="inline-flex items-center gap-1 rounded border border-red-500/40 bg-red-500/10 px-3 py-1.5 text-red-300 hover:bg-red-500/20"
                    >
                      <X className="h-3.5 w-3.5" /> Reject
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
