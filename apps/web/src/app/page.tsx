import Link from 'next/link';
import { ShieldCheck, Swords, Trophy, Table2, ScanEye, Lock } from 'lucide-react';
import { InfaLogo } from '@/components/InfaLogo';
import { getSessionFromCookies } from '@/lib/session';

const CAPABILITIES = [
  {
    icon: Swords,
    title: 'Scrims & Ultimate Scrims',
    desc: 'Transactional slot allocation, waitlist auto-promotion, reservations, and Cancel-Claim panels.',
  },
  {
    icon: Trophy,
    title: 'Tournament Engine',
    desc: 'Multi-group lobbies with configurable BGMI placement points, finish multipliers, and tie-breakers.',
  },
  {
    icon: ScanEye,
    title: 'Free Local OCR Verification',
    desc: 'Tesseract + Sharp preprocessing, SHA-256 duplicate checks, math anomaly detection, and staff review.',
  },
  {
    icon: Table2,
    title: 'Automatic Points Tables',
    desc: 'Match-wise totals, manual score adjustments, instant tie-break sorting, and CSV exports.',
  },
  {
    icon: Lock,
    title: 'Secure Room IDP Dispatch',
    desc: 'Role-gated room credentials with scheduled auto-deletion and zero plaintext credential logging.',
  },
  {
    icon: ShieldCheck,
    title: '100% Free Forever',
    desc: 'No subscriptions, no premium roles, no paid plans. Every feature unlocked for every BGMI community.',
  },
];

export default async function HomePage() {
  const session = await getSessionFromCookies();

  return (
    <div className="min-h-screen bg-[#09090B] text-[#FAFAFA] flex flex-col">
      <header className="border-b border-[#242428]">
        <div className="mx-auto max-w-6xl px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <InfaLogo size={32} />
            <span className="font-semibold tracking-tight text-lg">INFA QT</span>
            <span className="ml-2 rounded border border-[#242428] bg-[#111113] px-2 py-0.5 text-[11px] font-mono uppercase tracking-wider text-[#10B981]">
              100% Free
            </span>
          </div>
          <div>
            {session ? (
              <Link
                href="/dashboard"
                className="rounded-md bg-[#10B981] px-4 py-2 text-sm font-medium text-white hover:bg-[#059669] transition-colors"
              >
                Open Dashboard
              </Link>
            ) : (
              <a
                href="/api/auth/login"
                className="rounded-md bg-[#10B981] px-4 py-2 text-sm font-medium text-white hover:bg-[#059669] transition-colors"
              >
                Sign in with Discord
              </a>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 mx-auto max-w-6xl w-full px-6 py-16">
        <div className="max-w-3xl">
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-[#10B981] mb-3">
            BGMI Competitive Esports Platform
          </p>
          <h1 className="text-4xl sm:text-5xl font-semibold tracking-tight leading-tight text-[#FAFAFA]">
            Zero-cost esports automation built for serious BGMI organizers.
          </h1>
          <p className="mt-5 text-base text-[#A1A1AA] leading-relaxed">
            Run daily scrims, multi-group tournaments, points tables, room credential distribution,
            and screenshot audits from Discord and one unified dashboard—without paywalls or premium tiers.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            {session ? (
              <Link
                href="/dashboard"
                className="rounded-md bg-[#10B981] px-5 py-2.5 text-sm font-medium text-white hover:bg-[#059669] transition-colors"
              >
                Go to Dashboard
              </Link>
            ) : (
              <a
                href="/api/auth/login"
                className="rounded-md bg-[#10B981] px-5 py-2.5 text-sm font-medium text-white hover:bg-[#059669] transition-colors"
              >
                Continue with Discord OAuth2
              </a>
            )}
          </div>
        </div>

        <section className="mt-16 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {CAPABILITIES.map((cap) => {
            const Icon = cap.icon;
            return (
              <div
                key={cap.title}
                className="rounded-lg border border-[#242428] bg-[#111113] p-5 flex flex-col gap-3"
              >
                <div className="h-9 w-9 rounded-md border border-[#242428] bg-[#09090B] flex items-center justify-center text-[#10B981]">
                  <Icon className="h-4 w-4" />
                </div>
                <h2 className="text-sm font-semibold text-[#FAFAFA]">{cap.title}</h2>
                <p className="text-xs text-[#A1A1AA] leading-relaxed">{cap.desc}</p>
              </div>
            );
          })}
        </section>
      </main>

      <footer className="border-t border-[#242428] py-6 text-center text-xs text-[#A1A1AA]">
        INFA QT • Open & Completely Free Esports Management Platform
      </footer>
    </div>
  );
}
