export function InfaLogo({ size = 32 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 128 128"
      fill="none"
      aria-label="INFA QT logo"
    >
      <rect width="128" height="128" rx="24" fill="#09090B" stroke="#242428" strokeWidth="4" />
      <path d="M64 20L100 40V88L64 108L28 88V40L64 20Z" stroke="#10B981" strokeWidth="5" fill="#111113" />
      <path d="M46 46H56V82H46V46Z" fill="#FAFAFA" />
      <path d="M64 46H82V56H74V72H82V82H64V46Z" fill="#10B981" />
    </svg>
  );
}
