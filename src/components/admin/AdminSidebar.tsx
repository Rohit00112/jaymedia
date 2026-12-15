'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  LayoutDashboard,
  Calendar,
  Users,
  Image as ImageIcon,
  Newspaper,
  Inbox,
  Settings,
  ExternalLink,
  LogOut,
  Video,
  Ticket,
  Activity,
  ShieldCheck,
  QrCode,
  IdCard,
} from 'lucide-react';
import { useAuth } from '@/lib/firebase/auth-context';
import { siteConfig } from '@/config/site';
import { cn } from '@/lib/utils';

const ADMIN_NAV = [
  { label: 'Overview', href: '/admin', icon: LayoutDashboard },
  { label: 'Booking Details', href: '/admin/bookings', icon: Ticket },
  { label: 'Bulk QR Generator', href: '/admin/qr-generator', icon: QrCode },
  { label: 'Team ID & Access', href: '/admin/team-access', icon: IdCard },
  { label: 'Gate Monitoring', href: '/admin/monitoring', icon: Activity },
  { label: 'Gate Scanners', href: '/admin/scanners', icon: ShieldCheck },
  { label: 'Events & Pageants', href: '/admin/events', icon: Calendar },
  { label: 'Client Inquiries', href: '/admin/inquiries', icon: Inbox },
  { label: 'YouTube & Videos', href: '/admin/videos', icon: Video },
  { label: 'News & Press', href: '/admin/news', icon: Newspaper },
  { label: 'Team & Leadership', href: '/admin/team', icon: Users },
  { label: 'Gallery Vault', href: '/admin/gallery', icon: ImageIcon },
  { label: 'Site Settings', href: '/admin/settings', icon: Settings },
];

export default function AdminSidebar() {
  const pathname = usePathname();
  const { user, logout } = useAuth();
  const [bookingCount, setBookingCount] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      if (!user) return;
      try {
        const token = await user.getIdToken();
        const res = await fetch('/api/admin/ticketing/counts', {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        });
        if (!res.ok) return;
        const json = await res.json();
        if (active && typeof json?.total === 'number') {
          setBookingCount(json.total);
        }
      } catch {
        // Ignore badge fetch failure
      }
    })();
    return () => {
      active = false;
    };
  }, [user]);

  return (
    <aside className="sticky top-0 z-30 flex w-full shrink-0 flex-col border-b border-line bg-white lg:static lg:h-dvh lg:w-64 lg:border-b-0 lg:border-r">
      {/* Brand Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-line px-4 py-3 sm:px-5 sm:py-4 lg:px-6 lg:py-5">
        <Link href="/admin" className="flex items-center gap-2.5 sm:gap-3">
          <Image
            src={siteConfig.logo}
            alt="Jay Media Management"
            width={110}
            height={40}
            className="h-7 w-auto object-contain"
          />
          <span className="rounded-md bg-forest-soft px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-forest">
            Admin
          </span>
        </Link>

        <div className="flex items-center gap-1.5 lg:hidden">
          <Link
            href="/"
            target="_blank"
            className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1.5 text-xs font-medium text-muted transition-colors hover:text-ink"
          >
            <span>Site</span>
            <ExternalLink className="h-3 w-3" />
          </Link>
          <button
            type="button"
            onClick={() => logout()}
            title="Sign out"
            aria-label="Sign out"
            className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1.5 text-xs font-medium text-muted transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
          >
            <LogOut className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Navigation */}
      <nav
        aria-label="Admin Navigation"
        className="flex gap-1 overflow-x-auto px-3 py-2.5 no-scrollbar lg:min-h-0 lg:flex-1 lg:flex-col lg:gap-1 lg:overflow-x-hidden lg:overflow-y-auto lg:px-3.5 lg:py-4"
      >
        {ADMIN_NAV.map((item) => {
          const Icon = item.icon;
          const isActive =
            item.href === '/admin'
              ? pathname === '/admin'
              : pathname === item.href || pathname.startsWith(`${item.href}/`);

          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={isActive ? 'page' : undefined}
              className={cn(
                'flex shrink-0 items-center justify-between gap-2.5 whitespace-nowrap rounded-lg px-3 py-2.5 text-xs font-medium transition-all duration-150',
                isActive
                  ? 'bg-forest text-white shadow-2xs'
                  : 'text-muted hover:bg-paper-deep hover:text-ink'
              )}
            >
              <span className="flex items-center gap-2.5">
                <Icon
                  className={cn(
                    'h-4 w-4 shrink-0',
                    isActive ? 'text-white' : 'text-muted'
                  )}
                />
                <span>{item.label}</span>
              </span>
              {item.href === '/admin/bookings' &&
                bookingCount !== null &&
                bookingCount > 0 && (
                  <span
                    className={cn(
                      'rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold',
                      isActive
                        ? 'bg-white/20 text-white'
                        : 'bg-forest-soft text-forest'
                    )}
                  >
                    {bookingCount}
                  </span>
                )}
            </Link>
          );
        })}
      </nav>

      {/* Footer / User Session */}
      <div className="hidden shrink-0 border-t border-line p-4 lg:block">
        <Link
          href="/"
          target="_blank"
          className="flex items-center justify-between rounded-lg border border-line bg-paper px-3.5 py-2 text-xs font-medium text-ink transition-colors hover:border-line-strong hover:bg-paper-deep"
        >
          <span>Open Live Website</span>
          <ExternalLink className="h-3.5 w-3.5 text-forest" />
        </Link>

        <div className="mt-3 flex items-center justify-between rounded-lg bg-paper-deep/60 px-3 py-2.5">
          <div className="min-w-0 pr-2">
            <span className="block truncate text-xs font-semibold text-ink">
              {user?.email || 'admin@jaymedia.com'}
            </span>
            <span className="mt-0.5 block text-[10px] text-muted">
              Administrator
            </span>
          </div>
          <button
            type="button"
            onClick={() => logout()}
            title="Sign out"
            aria-label="Sign out"
            className="rounded-lg p-1.5 text-muted transition-colors hover:bg-white hover:text-danger"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </aside>
  );
}
