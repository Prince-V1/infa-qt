import type { Metadata } from 'next';
import { Inter, JetBrains_Mono } from 'next/font/google';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-sans' });
const mono = JetBrains_Mono({ subsets: ['latin'], variable: '--font-mono' });

export const metadata: Metadata = {
  title: 'INFA QT — BGMI Esports Operations Dashboard',
  description:
    'Complete 100% free BGMI scrims, tournaments, OCR verification, points tables, and server management platform.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${mono.variable} dark`}>
      <body className="min-h-screen bg-[#09090B] text-[#FAFAFA] antialiased selection:bg-[#10B981] selection:text-white">
        {children}
      </body>
    </html>
  );
}
