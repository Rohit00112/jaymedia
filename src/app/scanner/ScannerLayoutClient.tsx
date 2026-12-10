'use client';

import { Suspense } from 'react';
import { Loader2 } from 'lucide-react';
import { AuthProvider } from '@/lib/firebase/auth-context';
import PwaInstallPrompt from '@/components/pwa/PwaInstallPrompt';

export default function ScannerLayoutClient({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <AuthProvider>
      <Suspense
        fallback={
          <div className="flex min-h-screen items-center justify-center gap-2 bg-paper font-sans text-sm text-muted">
            <Loader2 className="h-4 w-4 animate-spin text-forest" />
            <span>Loading Gate Scanner...</span>
          </div>
        }
      >
        {children}
        <PwaInstallPrompt app="scanner" />
      </Suspense>
    </AuthProvider>
  );
}
