import type { Metadata, Viewport } from 'next';
import ScannerLayoutClient from './ScannerLayoutClient';

export const metadata: Metadata = {
  title: {
    default: 'JM Gate Scanner',
    template: '%s | JM Gate Scanner',
  },
  description:
    'Mobile entry-gate QR ticket verification terminal for JAY MEDIA events.',
  manifest: '/scanner-manifest.webmanifest',
  appleWebApp: {
    capable: true,
    title: 'JM Scanner',
    statusBarStyle: 'default',
  },
  icons: {
    icon: [
      { url: '/icons/scanner-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/scanner-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/icons/scanner-192.png', sizes: '192x192', type: 'image/png' }],
  },
};

export const viewport: Viewport = {
  themeColor: '#01402B',
  colorScheme: 'light',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function ScannerLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <ScannerLayoutClient>{children}</ScannerLayoutClient>;
}
