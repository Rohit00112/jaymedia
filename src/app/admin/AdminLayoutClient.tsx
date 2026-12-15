'use client';

import { Suspense, useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Loader2, ShieldAlert } from 'lucide-react';
import { AuthProvider, useAuth } from '@/lib/firebase/auth-context';
import AdminSidebar from '@/components/admin/AdminSidebar';
import PwaInstallPrompt from '@/components/pwa/PwaInstallPrompt';

function AdminLayoutInner({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, loading, isAdmin, logout } = useAuth();
  const isLoginPage = pathname === '/admin/login';
  const [serverChecked, setServerChecked] = useState(false);
  const [serverAuthorized, setServerAuthorized] = useState(false);

  useEffect(() => {
    if (!loading && !user && !isLoginPage) {
      router.replace('/admin/login');
    }
  }, [loading, user, isLoginPage, router]);

  useEffect(() => {
    if (loading || !user || isLoginPage) return;

    if (isAdmin) {
      queueMicrotask(() => {
        setServerAuthorized(true);
        setServerChecked(true);
      });
      return;
    }

    let active = true;
    (async () => {
      try {
        const token = await user.getIdToken();
        const res = await fetch('/api/admin/overview', {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        });
        if (!active) return;
        setServerAuthorized(res.ok);
      } catch {
        if (active) setServerAuthorized(false);
      } finally {
        if (active) setServerChecked(true);
      }
    })();

    return () => {
      active = false;
    };
  }, [loading, user, isAdmin, isLoginPage]);

  if (isLoginPage) {
    return (
      <main className="min-h-screen bg-paper text-ink">
        {children}
        <PwaInstallPrompt app="admin" />
      </main>
    );
  }

  if (loading || !user || (!isAdmin && !serverChecked)) {
    return (
      <div className="flex min-h-screen items-center justify-center gap-2.5 bg-paper font-sans text-sm text-muted">
        <Loader2 className="h-4 w-4 animate-spin text-forest" />
        <span>Verifying administrator session...</span>
      </div>
    );
  }

  if (!isAdmin && !serverAuthorized) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper px-6 font-sans text-ink">
        <div className="w-full max-w-md rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-sm">
          <ShieldAlert className="mx-auto h-8 w-8 text-rose-600" />
          <h1 className="mt-3 text-lg font-bold">Administrator Access Denied</h1>
          <p className="mt-1.5 text-xs text-muted">
            Your signed-in account ({user.email}) is not authorized to open the Jay Media Studio control panel.
          </p>
          <div className="mt-5 flex justify-center gap-2.5">
            <button
              type="button"
              onClick={() => void logout().then(() => router.replace('/admin/login'))}
              className="rounded-lg bg-forest px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover"
            >
              Sign Out &amp; Switch Account
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-paper pb-safe font-sans text-ink lg:h-dvh lg:flex-row lg:overflow-hidden">
      <AdminSidebar />
      <main className="min-w-0 flex-1 bg-paper px-3.5 py-5 pb-20 sm:px-8 sm:pb-10 lg:h-dvh lg:overflow-y-auto lg:px-10 lg:py-8">
        <div className="mx-auto max-w-6xl">{children}</div>
      </main>
      <PwaInstallPrompt app="admin" />
    </div>
  );
}

export default function AdminLayoutClient({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <AuthProvider>
      <Suspense
        fallback={
          <div className="flex min-h-screen items-center justify-center gap-2.5 bg-paper font-sans text-sm text-muted">
            <Loader2 className="h-4 w-4 animate-spin text-forest" />
            <span>Initializing Jay Media Admin...</span>
          </div>
        }
      >
        <AdminLayoutInner>{children}</AdminLayoutInner>
      </Suspense>
    </AuthProvider>
  );
}
