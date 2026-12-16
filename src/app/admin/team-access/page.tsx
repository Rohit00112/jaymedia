'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Download,
  Edit3,
  Eye,
  FileSpreadsheet,
  Filter,
  IdCard,
  Loader2,
  MapPin,
  Phone,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  RotateCw,
  Search,
  ShieldCheck,
  ToggleLeft,
  ToggleRight,
  Trash2,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { ImageUploadField } from '@/components/admin/FormControls';
import { siteConfig } from '@/config/site';
import { useAuth } from '@/lib/firebase/auth-context';
import { DEFAULT_CONCERT_EVENT_ID } from '@/lib/ticketing/seed';
import {
  DEFAULT_TEAM_ACCESS_CATEGORIES,
  type PublicTeamMemberRecord,
  type TeamAccessDashboardStats,
  type TeamAccessScanLogDocument,
  type TeamScanDirection,
  type TeamScanOutcome,
} from '@/lib/ticketing/types';
import { cn } from '@/lib/utils';
import type { TeamIdCardEntry, TeamIdCardLayout } from '@/lib/teamIdCardPdfCore';

interface EventOption {
  slug: string;
  title: string;
}

const EMPTY_STATS: TeamAccessDashboardStats = {
  totalMembers: 0,
  activeQrCodes: 0,
  inactiveQrCodes: 0,
  currentlyInside: 0,
  totalScans: 0,
  totalSuccessfulEntries: 0,
  totalExits: 0,
  totalDeniedScans: 0,
  totalInvalidOrInactiveScans: 0,
  entriesByCategory: [],
  entriesByLocation: [],
  availableCategories: [...DEFAULT_TEAM_ACCESS_CATEGORIES],
};

function formatDateTime(iso?: string | null): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-NP', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function getInitials(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'JM';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
}

export default function AdminTeamAccessPage() {
  const { user } = useAuth();

  const [events, setEvents] = useState<EventOption[]>([
    { slug: DEFAULT_CONCERT_EVENT_ID, title: 'Atif Aslam Live in Nepal' },
  ]);
  const [selectedEventId, setSelectedEventId] = useState<string>(
    DEFAULT_CONCERT_EVENT_ID
  );

  const [activeTab, setActiveTab] = useState<'members' | 'history'>('members');
  const [members, setMembers] = useState<PublicTeamMemberRecord[]>([]);
  const [stats, setStats] = useState<TeamAccessDashboardStats>(EMPTY_STATS);
  const [recentLogs, setRecentLogs] = useState<TeamAccessScanLogDocument[]>([]);
  const [historyLogs, setHistoryLogs] = useState<TeamAccessScanLogDocument[]>(
    []
  );

  const [loading, setLoading] = useState(true);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [busyMemberId, setBusyMemberId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  // Member Directory Filters & Selection
  const [memberSearch, setMemberSearch] = useState('');
  const [memberCategoryFilter, setMemberCategoryFilter] = useState('ALL');
  const [memberLocationFilter, setMemberLocationFilter] = useState('ALL');
  const [memberStatusFilter, setMemberStatusFilter] = useState<
    'ALL' | 'active' | 'inactive'
  >('ALL');
  const [selectedMemberIds, setSelectedMemberIds] = useState<string[]>([]);

  // History & Report Filters
  const [logSearch, setLogSearch] = useState('');
  const [logMemberFilter, setLogMemberFilter] = useState('ALL');
  const [logCategoryFilter, setLogCategoryFilter] = useState('ALL');
  const [logLocationFilter, setLogLocationFilter] = useState('ALL');
  const [logDirectionFilter, setLogDirectionFilter] = useState<
    'ALL' | TeamScanDirection
  >('ALL');
  const [logOutcomeFilter, setLogOutcomeFilter] = useState<
    'ALL' | TeamScanOutcome
  >('ALL');
  const [logDateFrom, setLogDateFrom] = useState('');
  const [logDateTo, setLogDateTo] = useState('');

  // Create / Edit Member Modal
  const [memberModalOpen, setMemberModalOpen] = useState(false);
  const [editingMember, setEditingMember] =
    useState<PublicTeamMemberRecord | null>(null);
  const [formFullName, setFormFullName] = useState('');
  const [formPhone, setFormPhone] = useState('');
  const [formEmail, setFormEmail] = useState('');
  const [formRoleTitle, setFormRoleTitle] = useState('');
  const [formPhotoUrl, setFormPhotoUrl] = useState('');
  const [formCategories, setFormCategories] = useState<string[]>([
    'General Team Access',
  ]);
  const [customCatDraft, setCustomCatDraft] = useState('');
  const [savingMember, setSavingMember] = useState(false);

  // Digital ID Card Preview Modal
  const [previewMember, setPreviewMember] =
    useState<PublicTeamMemberRecord | null>(null);
  const [previewQrDataUrl, setPreviewQrDataUrl] = useState<string>('');
  const [previewLoading, setPreviewLoading] = useState(false);

  // Regenerate / Delete Confirmations
  const [confirmRegenMember, setConfirmRegenMember] =
    useState<PublicTeamMemberRecord | null>(null);
  const [confirmDeleteMember, setConfirmDeleteMember] =
    useState<PublicTeamMemberRecord | null>(null);

  const getAuthHeaders = useCallback(async (): Promise<HeadersInit> => {
    const token = user ? await user.getIdToken() : undefined;
    return token ? { Authorization: `Bearer ${token}` } : {};
  }, [user]);

  // Load Events list
  useEffect(() => {
    let active = true;
    fetch('/api/events?all=1')
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!active || !Array.isArray(json?.events)) return;
        const mapped: EventOption[] = json.events.map(
          (ev: { slug: string; title: string }) => ({
            slug: ev.slug,
            title: ev.title,
          })
        );
        if (!mapped.some((e) => e.slug === DEFAULT_CONCERT_EVENT_ID)) {
          mapped.unshift({
            slug: DEFAULT_CONCERT_EVENT_ID,
            title: 'Atif Aslam Live in Nepal',
          });
        }
        setEvents(mapped);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const loadOverview = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!user) return;
      if (!opts?.silent) setLoading(true);
      try {
        const headers = await getAuthHeaders();
        const res = await fetch(
          `/api/admin/team-access?eventId=${encodeURIComponent(selectedEventId)}`,
          { headers, cache: 'no-store' }
        );
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (!opts?.silent) {
            setFeedback({
              ok: false,
              message: json?.error || 'Failed to load team access records.',
            });
          }
          return;
        }
        setMembers(
          Array.isArray(json.members)
            ? (json.members as PublicTeamMemberRecord[])
            : []
        );
        if (json.stats) {
          setStats(json.stats as TeamAccessDashboardStats);
        }
        if (Array.isArray(json.recentLogs)) {
          setRecentLogs(json.recentLogs as TeamAccessScanLogDocument[]);
        }
      } catch {
        if (!opts?.silent) {
          setFeedback({
            ok: false,
            message: 'Network error loading team access console.',
          });
        }
      } finally {
        if (!opts?.silent) setLoading(false);
      }
    },
    [getAuthHeaders, selectedEventId, user]
  );

  const loadHistoryLogs = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!user) return;
      if (!opts?.silent) setHistoryLoading(true);
      try {
        const headers = await getAuthHeaders();
        const qs = new URLSearchParams();
        qs.set('eventId', selectedEventId);
        if (logMemberFilter !== 'ALL') qs.set('memberId', logMemberFilter);
        if (logCategoryFilter !== 'ALL') qs.set('category', logCategoryFilter);
        if (logLocationFilter !== 'ALL') qs.set('locationId', logLocationFilter);
        if (logDirectionFilter !== 'ALL')
          qs.set('direction', logDirectionFilter);
        if (logOutcomeFilter !== 'ALL') qs.set('outcome', logOutcomeFilter);
        if (logDateFrom) qs.set('dateFrom', logDateFrom);
        if (logDateTo) qs.set('dateTo', logDateTo);
        if (logSearch.trim()) qs.set('search', logSearch.trim());

        const res = await fetch(`/api/admin/team-access/logs?${qs.toString()}`, {
          headers,
          cache: 'no-store',
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok && Array.isArray(json.logs)) {
          setHistoryLogs(json.logs as TeamAccessScanLogDocument[]);
        }
      } finally {
        if (!opts?.silent) setHistoryLoading(false);
      }
    },
    [
      getAuthHeaders,
      logCategoryFilter,
      logDateFrom,
      logDateTo,
      logDirectionFilter,
      logLocationFilter,
      logMemberFilter,
      logOutcomeFilter,
      logSearch,
      selectedEventId,
      user,
    ]
  );

  useEffect(() => {
    queueMicrotask(() => {
      void loadOverview();
    });
  }, [loadOverview]);

  useEffect(() => {
    if (activeTab === 'history') {
      queueMicrotask(() => {
        void loadHistoryLogs();
      });
    }
  }, [activeTab, loadHistoryLogs]);

  // Live automatic statistics sync every 10 seconds while tab is visible
  useEffect(() => {
    if (!user) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadOverview({ silent: true });
        if (activeTab === 'history') {
          void loadHistoryLogs({ silent: true });
        }
      }
    }, 10000);
    return () => window.clearInterval(timer);
  }, [activeTab, loadHistoryLogs, loadOverview, user]);

  const allKnownCategories = useMemo(() => {
    const set = new Set<string>([
      ...DEFAULT_TEAM_ACCESS_CATEGORIES,
      ...(stats.availableCategories || []),
      ...formCategories,
    ]);
    for (const m of members) {
      for (const c of m.accessCategories) set.add(c);
    }
    return Array.from(set);
  }, [formCategories, members, stats.availableCategories]);

  const allKnownLocations = useMemo(() => {
    const map = new Map<string, string>();
    for (const loc of stats.entriesByLocation) {
      map.set(loc.locationId, loc.locationName);
    }
    for (const l of recentLogs) {
      if (l.locationId) map.set(l.locationId, l.locationName || l.locationId);
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [recentLogs, stats.entriesByLocation]);

  const filteredMembers = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    return members.filter((m) => {
      if (memberStatusFilter !== 'ALL' && m.qrStatus !== memberStatusFilter) {
        return false;
      }
      if (
        memberCategoryFilter !== 'ALL' &&
        !m.accessCategories.some(
          (c) => c.toLowerCase() === memberCategoryFilter.toLowerCase()
        )
      ) {
        return false;
      }
      if (
        memberLocationFilter !== 'ALL' &&
        (m.lastScannedLocation || '').toLowerCase() !==
          memberLocationFilter.toLowerCase()
      ) {
        return false;
      }
      if (!q) return true;
      return (
        m.fullName.toLowerCase().includes(q) ||
        m.phone.toLowerCase().includes(q) ||
        m.memberId.toLowerCase().includes(q) ||
        (m.roleTitle || '').toLowerCase().includes(q)
      );
    });
  }, [
    memberCategoryFilter,
    memberLocationFilter,
    memberSearch,
    memberStatusFilter,
    members,
  ]);

  const openCreateModal = () => {
    setEditingMember(null);
    setFormFullName('');
    setFormPhone('');
    setFormEmail('');
    setFormRoleTitle('');
    setFormPhotoUrl('');
    setFormCategories(['General Team Access']);
    setCustomCatDraft('');
    setMemberModalOpen(true);
  };

  const openEditModal = (member: PublicTeamMemberRecord) => {
    setEditingMember(member);
    setFormFullName(member.fullName);
    setFormPhone(member.phone);
    setFormEmail(member.email || '');
    setFormRoleTitle(member.roleTitle || '');
    setFormPhotoUrl(member.photoUrl || '');
    setFormCategories(
      member.accessCategories.length > 0
        ? [...member.accessCategories]
        : ['General Team Access']
    );
    setCustomCatDraft('');
    setMemberModalOpen(true);
  };

  const toggleFormCategory = (cat: string) => {
    setFormCategories((prev) => {
      const exists = prev.some((c) => c.toLowerCase() === cat.toLowerCase());
      if (exists) {
        return prev.filter((c) => c.toLowerCase() !== cat.toLowerCase());
      }
      return [...prev, cat];
    });
  };

  const handleAddCustomCategory = () => {
    const clean = customCatDraft.trim();
    if (!clean) return;
    if (
      !formCategories.some((c) => c.toLowerCase() === clean.toLowerCase())
    ) {
      setFormCategories((prev) => [...prev, clean]);
    }
    setCustomCatDraft('');
  };

  const handleSaveMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (formCategories.length === 0) {
      setFeedback({
        ok: false,
        message: 'Select at least one access category for this team member.',
      });
      return;
    }

    setSavingMember(true);
    setFeedback(null);

    try {
      const headers = await getAuthHeaders();
      const isEdit = Boolean(editingMember);
      const res = await fetch('/api/admin/team-access', {
        method: isEdit ? 'PATCH' : 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(
          isEdit
            ? {
                memberId: editingMember!.memberId,
                action: 'update_profile',
                fullName: formFullName.trim(),
                phone: formPhone.trim(),
                email: formEmail.trim(),
                roleTitle: formRoleTitle.trim(),
                photoUrl: formPhotoUrl.trim(),
                accessCategories: formCategories,
              }
            : {
                eventId: selectedEventId,
                fullName: formFullName.trim(),
                phone: formPhone.trim(),
                email: formEmail.trim(),
                roleTitle: formRoleTitle.trim(),
                photoUrl: formPhotoUrl.trim(),
                accessCategories: formCategories,
              }
        ),
      });

      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({
          ok: false,
          message: json?.error || 'Could not save team member profile.',
        });
        return;
      }

      setFeedback({
        ok: true,
        message: isEdit
          ? `Updated profile & access permissions for ${json.member.fullName} (${json.member.memberId}).`
          : `Created team profile & unique QR ID for ${json.member.fullName} (${json.member.memberId}).`,
      });
      setMemberModalOpen(false);
      await loadOverview();
    } catch {
      setFeedback({
        ok: false,
        message: 'Network error while saving team member.',
      });
    } finally {
      setSavingMember(false);
    }
  };

  const handleToggleQrStatus = async (member: PublicTeamMemberRecord) => {
    setBusyMemberId(member.memberId);
    setFeedback(null);
    const nextStatus = member.qrStatus === 'active' ? 'inactive' : 'active';
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/team-access', {
        method: 'PATCH',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          memberId: member.memberId,
          action: 'set_qr_status',
          qrStatus: nextStatus,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({
          ok: false,
          message: json?.error || 'Failed to toggle QR status.',
        });
        return;
      }
      setFeedback({
        ok: true,
        message: `QR ID ${member.memberId} is now ${nextStatus.toUpperCase()}.`,
      });
      await loadOverview();
    } finally {
      setBusyMemberId(null);
    }
  };

  const handleConfirmRegenerateQr = async () => {
    if (!confirmRegenMember) return;
    const target = confirmRegenMember;
    setBusyMemberId(target.memberId);
    setConfirmRegenMember(null);
    setFeedback(null);

    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/admin/team-access', {
        method: 'PATCH',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          memberId: target.memberId,
          action: 'regenerate_qr',
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({
          ok: false,
          message: json?.error || 'Failed to regenerate QR code.',
        });
        return;
      }
      setFeedback({
        ok: true,
        message: `Regenerated new QR code (v${json.member.qrVersion}) for ${target.fullName}. Previous printed QR cards are now rejected.`,
      });
      await loadOverview();
    } finally {
      setBusyMemberId(null);
    }
  };

  const handleConfirmDeleteMember = async () => {
    if (!confirmDeleteMember) return;
    const target = confirmDeleteMember;
    setBusyMemberId(target.memberId);
    setConfirmDeleteMember(null);
    setFeedback(null);

    try {
      const headers = await getAuthHeaders();
      const res = await fetch(
        `/api/admin/team-access?memberId=${encodeURIComponent(target.memberId)}`,
        {
          method: 'DELETE',
          headers,
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({
          ok: false,
          message: json?.error || 'Failed to delete team member.',
        });
        return;
      }
      setSelectedMemberIds((prev) =>
        prev.filter((id) => id !== target.memberId)
      );
      setFeedback({
        ok: true,
        message: `Removed team member ${target.fullName} (${target.memberId}).`,
      });
      await loadOverview();
    } finally {
      setBusyMemberId(null);
    }
  };

  const openDigitalIdPreview = async (member: PublicTeamMemberRecord) => {
    setPreviewMember(member);
    setPreviewQrDataUrl('');
    setPreviewLoading(true);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(
        `/api/admin/team-access/id-card?memberId=${encodeURIComponent(
          member.memberId
        )}&format=preview`,
        { headers, cache: 'no-store' }
      );
      const json = await res.json().catch(() => ({}));
      if (res.ok && typeof json.qrDataUrl === 'string') {
        setPreviewQrDataUrl(json.qrDataUrl);
      } else {
        setFeedback({
          ok: false,
          message: json?.error || 'Could not load digital QR preview.',
        });
      }
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleDownloadIdCardsPdf = async (params: {
    key: string;
    query: string;
    fallbackFilename: string;
  }) => {
    setDownloadingKey(params.key);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders();
      const qs = new URLSearchParams(params.query);
      qs.set('format', 'payload');
      const res = await fetch(`/api/admin/team-access/id-card?${qs.toString()}`, {
        headers,
        cache: 'no-store',
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setFeedback({
          ok: false,
          message: json?.error || `Failed to generate ID Card PDF (HTTP ${res.status}).`,
        });
        return;
      }

      const payload = (await res.json()) as {
        entries?: TeamIdCardEntry[];
        layout?: TeamIdCardLayout;
        filename?: string;
      };
      const entries = Array.isArray(payload.entries) ? payload.entries : [];
      if (entries.length === 0) {
        setFeedback({
          ok: false,
          message: 'No matching team members found to generate ID cards.',
        });
        return;
      }

      const { generateTeamMemberIdCardsPdfInBrowser } = await import(
        '@/lib/teamIdCardPdfClient'
      );
      const pdfBytes = await generateTeamMemberIdCardsPdfInBrowser(entries, {
        layout: payload.layout ?? 'auto',
      });

      const blob = new Blob([new Uint8Array(pdfBytes)], {
        type: 'application/pdf',
      });
      const filename = payload.filename || params.fallbackFilename;
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 2500);
    } catch (err) {
      setFeedback({
        ok: false,
        message:
          err instanceof Error && err.message
            ? `ID Card PDF error: ${err.message}`
            : 'Network error downloading ID Card PDF.',
      });
    } finally {
      setDownloadingKey(null);
    }
  };

  const handleExportHistoryCsv = async () => {
    setDownloadingKey('history_csv');
    setFeedback(null);
    try {
      const headers = await getAuthHeaders();
      const qs = new URLSearchParams();
      qs.set('eventId', selectedEventId);
      qs.set('format', 'csv');
      if (logMemberFilter !== 'ALL') qs.set('memberId', logMemberFilter);
      if (logCategoryFilter !== 'ALL') qs.set('category', logCategoryFilter);
      if (logLocationFilter !== 'ALL') qs.set('locationId', logLocationFilter);
      if (logDirectionFilter !== 'ALL') qs.set('direction', logDirectionFilter);
      if (logOutcomeFilter !== 'ALL') qs.set('outcome', logOutcomeFilter);
      if (logDateFrom) qs.set('dateFrom', logDateFrom);
      if (logDateTo) qs.set('dateTo', logDateTo);
      if (logSearch.trim()) qs.set('search', logSearch.trim());

      const res = await fetch(`/api/admin/team-access/logs?${qs.toString()}`, {
        headers,
      });
      if (!res.ok) {
        setFeedback({
          ok: false,
          message: 'Failed to export scanning history CSV.',
        });
        return;
      }

      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `JAYMEDIA-Team-Access-Report-${new Date()
        .toISOString()
        .slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 2500);
    } finally {
      setDownloadingKey(null);
    }
  };

  const toggleSelectAllFiltered = () => {
    const visibleIds = filteredMembers.map((m) => m.memberId);
    const allSelected =
      visibleIds.length > 0 &&
      visibleIds.every((id) => selectedMemberIds.includes(id));
    if (allSelected) {
      setSelectedMemberIds((prev) =>
        prev.filter((id) => !visibleIds.includes(id))
      );
    } else {
      setSelectedMemberIds(
        Array.from(new Set([...selectedMemberIds, ...visibleIds]))
      );
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-line pb-5 sm:flex-row sm:items-end">
        <div>
          <span className="eyebrow text-forest">
            Crew Identification &amp; Zone Permissions
          </span>
          <h1 className="display mt-1 text-2xl font-bold text-ink sm:text-3xl">
            Team QR ID &amp; Access Management
          </h1>
          <p className="mt-1 text-left text-sm text-muted">
            Issue <strong>Jaymedia Management Pvt. Ltd.</strong> branded QR ID
            cards, manage multi-category zone permissions, monitor entry
            counts, and export scan reports.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter by Event"
            value={selectedEventId}
            onChange={(e) => setSelectedEventId(e.target.value)}
            className="min-h-[40px] cursor-pointer rounded-lg border border-line bg-card px-3 py-2 text-xs font-semibold text-ink focus:border-forest focus:outline-none"
          >
            {events.map((ev) => (
              <option key={ev.slug} value={ev.slug}>
                {ev.title}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => {
              void loadOverview();
              if (activeTab === 'history') void loadHistoryLogs();
            }}
            className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-card px-3 py-2 text-xs font-semibold text-ink transition hover:border-forest"
          >
            <RefreshCw
              className={cn('h-3.5 w-3.5 text-forest', loading && 'animate-spin')}
            />
            <span>Refresh</span>
          </button>

          <Link
            href="/admin/scanners"
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-line bg-card px-3 py-2 text-xs font-semibold text-ink transition hover:border-forest"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-forest" />
            <span>Scanner Locations</span>
          </Link>

          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-lg bg-forest px-4 py-2 text-xs font-semibold text-white transition hover:bg-accent-hover"
          >
            <Plus className="h-4 w-4" />
            <span>Add Team Member</span>
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          role="status"
          className={cn(
            'flex items-center justify-between gap-3 rounded-lg border px-4 py-3 text-xs font-medium',
            feedback.ok
              ? 'border-forest/25 bg-forest-soft text-forest'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          )}
        >
          <div className="flex items-center gap-2">
            {feedback.ok ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{feedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="cursor-pointer rounded p-1 hover:bg-black/5"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Top Live KPI Cards */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <div className="rounded-xl border border-line bg-card p-4">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-muted">
            Team Members
          </p>
          <p className="mono mt-2 text-2xl font-bold text-ink">
            {stats.totalMembers}
          </p>
          <p className="mt-0.5 text-[11px] text-muted">Registered crew</p>
        </div>

        <div className="rounded-xl border border-line bg-card p-4">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-muted">
            Active QRs
          </p>
          <p className="mono mt-2 text-2xl font-bold text-forest">
            {stats.activeQrCodes}
          </p>
          <p className="mt-0.5 text-[11px] text-muted">
            {stats.inactiveQrCodes} deactivated
          </p>
        </div>

        <div className="rounded-xl border border-line bg-card p-4">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-muted">
            Entries
          </p>
          <p className="mono mt-2 text-2xl font-bold text-forest">
            {stats.totalSuccessfulEntries}
          </p>
          <p className="mt-0.5 text-[11px] text-muted">Successful zone entries</p>
        </div>

        <div className="rounded-xl border border-line bg-card p-4">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-muted">
            Total Scans
          </p>
          <p className="mono mt-2 text-2xl font-bold text-ink">
            {stats.totalScans}
          </p>
          <p className="mt-0.5 text-[11px] text-muted">All scan attempts</p>
        </div>

        <div className="rounded-xl border border-line bg-card p-4">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-muted">
            Denied / Invalid
          </p>
          <p className="mono mt-2 text-2xl font-bold text-rose-700">
            {stats.totalDeniedScans + stats.totalInvalidOrInactiveScans}
          </p>
          <p className="mt-0.5 text-[11px] text-muted">
            {stats.totalDeniedScans} zone • {stats.totalInvalidOrInactiveScans}{' '}
            inactive/inv
          </p>
        </div>
      </section>

      {/* Category-Wise & Location-Wise Statistics */}
      <section className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-line bg-card p-5">
          <h2 className="text-sm font-bold text-ink">
            Category-Wise Entry Statistics
          </h2>
          <p className="text-left text-xs text-muted">
            Assigned crew count and authorized entries per access zone
          </p>
          <div className="mt-3 divide-y divide-line">
            {stats.entriesByCategory.map((row) => (
              <div
                key={row.category}
                className="flex items-center justify-between gap-2 py-2 text-xs"
              >
                <div>
                  <span className="font-semibold text-ink">{row.category}</span>
                  <span className="ml-2 font-mono text-[11px] text-muted">
                    ({row.memberCount} members)
                  </span>
                </div>
                <div className="flex items-center gap-3 font-mono">
                  <span className="font-semibold text-forest">
                    {row.entries} entries
                  </span>
                  {row.denied > 0 && (
                    <span className="font-semibold text-rose-700">
                      {row.denied} denied
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-line bg-card p-5">
          <h2 className="text-sm font-bold text-ink">
            Location-Wise Entry Statistics
          </h2>
          <p className="text-left text-xs text-muted">
            Multi-scanner gate &amp; zone entrance activity
          </p>
          {stats.entriesByLocation.length === 0 ? (
            <p className="mt-4 rounded-lg border border-dashed border-line bg-paper-deep py-6 text-center text-xs text-muted">
              No team QR scans recorded at any scanning location yet.
            </p>
          ) : (
            <div className="mt-3 divide-y divide-line">
              {stats.entriesByLocation.map((loc) => (
                <div
                  key={loc.locationId}
                  className="flex items-center justify-between gap-2 py-2 text-xs"
                >
                  <div className="flex items-center gap-1.5">
                    <MapPin className="h-3.5 w-3.5 text-forest" />
                    <span className="font-semibold text-ink">
                      {loc.locationName}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 font-mono">
                    <span className="font-semibold text-forest">
                      {loc.entries} entries
                    </span>
                    <span className="font-semibold text-rose-700">
                      {loc.denied} denied
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Main Navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
        <div className="inline-flex rounded-xl border border-line bg-paper-deep p-1">
          <button
            type="button"
            onClick={() => setActiveTab('members')}
            className={cn(
              'inline-flex cursor-pointer items-center gap-2 rounded-lg px-4 py-2 text-xs font-bold transition',
              activeTab === 'members'
                ? 'bg-forest text-white shadow-xs'
                : 'text-muted hover:text-ink'
            )}
          >
            <Users className="h-3.5 w-3.5" />
            <span>Team Members &amp; QR ID Cards ({members.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={cn(
              'inline-flex cursor-pointer items-center gap-2 rounded-lg px-4 py-2 text-xs font-bold transition',
              activeTab === 'history'
                ? 'bg-forest text-white shadow-xs'
                : 'text-muted hover:text-ink'
            )}
          >
            <Clock className="h-3.5 w-3.5" />
            <span>Scanning History &amp; Reports ({stats.totalScans})</span>
          </button>
        </div>

        {activeTab === 'members' && members.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {selectedMemberIds.length > 0 && (
              <button
                type="button"
                disabled={Boolean(downloadingKey)}
                onClick={() =>
                  void handleDownloadIdCardsPdf({
                    key: 'selected_pdf',
                    query: `memberIds=${encodeURIComponent(
                      selectedMemberIds.join(',')
                    )}&eventId=${encodeURIComponent(selectedEventId)}`,
                    fallbackFilename: `JAYMEDIA-Selected-Team-IDs.pdf`,
                  })
                }
                className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-lg bg-forest px-3 py-1.5 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
              >
                {downloadingKey === 'selected_pdf' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Printer className="h-3.5 w-3.5" />
                )}
                <span>
                  Print Selected ({selectedMemberIds.length}) ID Cards
                </span>
              </button>
            )}

            <button
              type="button"
              disabled={Boolean(downloadingKey) || stats.activeQrCodes === 0}
              onClick={() =>
                void handleDownloadIdCardsPdf({
                  key: 'all_active_pdf',
                  query: `all=1&activeOnly=1&eventId=${encodeURIComponent(
                    selectedEventId
                  )}`,
                  fallbackFilename: 'JAYMEDIA-All-Active-Team-ID-Cards-A4.pdf',
                })
              }
              className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-lg border border-forest/30 bg-forest-soft px-3 py-1.5 text-xs font-semibold text-forest hover:border-forest disabled:opacity-50"
            >
              {downloadingKey === 'all_active_pdf' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              <span>Download All Active ID Cards (4/pg A4)</span>
            </button>
          </div>
        )}
      </div>

      {/* TAB 1: TEAM DIRECTORY & QR ID CARDS */}
      {activeTab === 'members' ? (
        <section className="overflow-hidden rounded-xl border border-line bg-card">
          {/* Search & Filters Bar */}
          <div className="grid gap-3 border-b border-line bg-paper-deep/50 p-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <input
                type="text"
                value={memberSearch}
                onChange={(e) => setMemberSearch(e.target.value)}
                placeholder="Search name, phone, member ID..."
                className="w-full rounded-lg border border-line bg-card py-2 pl-8 pr-3 text-xs text-ink focus:border-forest focus:outline-none"
              />
            </div>

            <select
              aria-label="Filter by Access Category"
              value={memberCategoryFilter}
              onChange={(e) => setMemberCategoryFilter(e.target.value)}
              className="cursor-pointer rounded-lg border border-line bg-card px-3 py-2 text-xs font-medium text-ink focus:border-forest focus:outline-none"
            >
              <option value="ALL">All Access Categories</option>
              {allKnownCategories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by Last Scanned Location"
              value={memberLocationFilter}
              onChange={(e) => setMemberLocationFilter(e.target.value)}
              className="cursor-pointer rounded-lg border border-line bg-card px-3 py-2 text-xs font-medium text-ink focus:border-forest focus:outline-none"
            >
              <option value="ALL">All Last Scanned Locations</option>
              {allKnownLocations.map((loc) => (
                <option key={loc.id} value={loc.name}>
                  {loc.name}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by QR Status"
              value={memberStatusFilter}
              onChange={(e) =>
                setMemberStatusFilter(
                  e.target.value as 'ALL' | 'active' | 'inactive'
                )
              }
              className="cursor-pointer rounded-lg border border-line bg-card px-3 py-2 text-xs font-medium text-ink focus:border-forest focus:outline-none"
            >
              <option value="ALL">All QR Statuses</option>
              <option value="active">Active QR Only</option>
              <option value="inactive">Deactivated QR Only</option>
            </select>
          </div>

          {loading ? (
            <div className="flex items-center justify-center gap-2 py-14 text-sm text-muted">
              <Loader2 className="h-4 w-4 animate-spin text-forest" />
              <span>Loading team profiles...</span>
            </div>
          ) : filteredMembers.length === 0 ? (
            <div className="p-12 text-center">
              <IdCard className="mx-auto mb-3 h-10 w-10 text-muted" />
              <p className="text-center text-sm font-semibold text-ink">
                {members.length === 0
                  ? 'No team members registered yet'
                  : 'No team members match your filters'}
              </p>
              <p className="mx-auto mt-1 max-w-md text-center text-xs text-muted">
                {members.length === 0
                  ? 'Add working team members to generate unique Jaymedia Management Pvt. Ltd. QR ID cards with multi-entry zone permissions.'
                  : 'Clear or adjust search and category filters above.'}
              </p>
              {members.length === 0 && (
                <button
                  type="button"
                  onClick={openCreateModal}
                  className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-forest px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover"
                >
                  <Plus className="h-4 w-4" />
                  <span>Add First Team Member</span>
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-line bg-paper-deep/60 text-[11px] font-semibold uppercase tracking-wider text-muted">
                  <tr>
                    <th className="px-4 py-3">
                      <input
                        type="checkbox"
                        aria-label="Select all visible team members"
                        checked={
                          filteredMembers.length > 0 &&
                          filteredMembers.every((m) =>
                            selectedMemberIds.includes(m.memberId)
                          )
                        }
                        onChange={toggleSelectAllFiltered}
                        className="h-3.5 w-3.5 cursor-pointer accent-forest"
                      />
                    </th>
                    <th className="px-4 py-3">Team Member</th>
                    <th className="px-4 py-3">Assigned Access Categories</th>
                    <th className="px-4 py-3">Entries &amp; Last Scan</th>
                    <th className="px-4 py-3">QR Status</th>
                    <th className="px-4 py-3 text-right">
                      ID Card &amp; Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {filteredMembers.map((member) => {
                    const isBusy = busyMemberId === member.memberId;
                    const isSelected = selectedMemberIds.includes(
                      member.memberId
                    );
                    return (
                      <tr
                        key={member.memberId}
                        className="hover:bg-paper-deep/30"
                      >
                        <td className="px-4 py-4 align-top">
                          <input
                            type="checkbox"
                            aria-label={`Select ${member.fullName}`}
                            checked={isSelected}
                            onChange={() =>
                              setSelectedMemberIds((prev) =>
                                prev.includes(member.memberId)
                                  ? prev.filter((id) => id !== member.memberId)
                                  : [...prev, member.memberId]
                              )
                            }
                            className="mt-1 h-3.5 w-3.5 cursor-pointer accent-forest"
                          />
                        </td>

                        <td className="px-4 py-4 align-top">
                          <div className="flex items-start gap-3">
                            {member.photoUrl ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={member.photoUrl}
                                alt={member.fullName}
                                className="h-11 w-11 shrink-0 rounded-lg border border-line object-cover"
                              />
                            ) : (
                              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-forest text-xs font-bold text-white">
                                {getInitials(member.fullName)}
                              </div>
                            )}
                            <div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-semibold text-ink">
                                  {member.fullName}
                                </span>
                                <span className="rounded bg-forest-soft px-1.5 py-0.5 font-mono text-[10px] font-bold text-forest">
                                  {member.memberId}
                                </span>
                              </div>
                              {member.roleTitle && (
                                <p className="text-left text-xs font-medium text-gold-deep">
                                  {member.roleTitle}
                                </p>
                              )}
                              <p className="mt-0.5 flex items-center gap-1 font-mono text-xs text-muted">
                                <Phone className="h-3 w-3" />
                                <span>{member.phone}</span>
                              </p>
                            </div>
                          </div>
                        </td>

                        <td className="px-4 py-4 align-top">
                          <div className="flex max-w-xs flex-wrap gap-1">
                            {member.accessCategories.map((cat) => (
                              <span
                                key={cat}
                                className="rounded border border-forest/20 bg-forest-soft px-2 py-0.5 text-[11px] font-semibold text-forest"
                              >
                                {cat}
                              </span>
                            ))}
                          </div>
                        </td>

                        <td className="px-4 py-4 align-top font-mono text-xs">
                          <div>
                            <span className="font-bold text-forest">
                              {member.totalEntries} entries
                            </span>
                            {member.totalDeniedScans > 0 && (
                              <>
                                <span className="mx-1 text-muted">•</span>
                                <span className="font-semibold text-rose-700">
                                  {member.totalDeniedScans} denied
                                </span>
                              </>
                            )}
                          </div>
                          <p className="mt-1 text-left font-sans text-[11px] text-muted">
                            {member.lastScannedAt
                              ? `${member.lastScannedLocation || 'Gate'} (${formatDateTime(
                                  member.lastScannedAt
                                )})`
                              : 'No scans yet'}
                          </p>
                        </td>

                        <td className="px-4 py-4 align-top">
                          <span
                            className={cn(
                              'inline-flex items-center rounded border px-2 py-0.5 font-mono text-[10px] font-bold uppercase',
                              member.qrStatus === 'active'
                                ? 'border-forest/25 bg-forest-soft text-forest'
                                : 'border-amber-300 bg-amber-50 text-amber-900'
                            )}
                          >
                            {member.qrStatus} • v{member.qrVersion}
                          </span>
                        </td>

                        <td className="px-4 py-4 align-top text-right">
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => void openDigitalIdPreview(member)}
                              title="View & Print Digital QR ID Card"
                              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-forest/30 bg-forest-soft px-2.5 py-1.5 text-xs font-semibold text-forest hover:border-forest"
                            >
                              <Eye className="h-3.5 w-3.5" />
                              <span>ID Card</span>
                            </button>

                            <button
                              type="button"
                              disabled={Boolean(downloadingKey)}
                              onClick={() =>
                                void handleDownloadIdCardsPdf({
                                  key: `pdf-${member.memberId}`,
                                  query: `memberId=${encodeURIComponent(
                                    member.memberId
                                  )}`,
                                  fallbackFilename: `JAYMEDIA-ID-CARD-${member.memberId}.pdf`,
                                })
                              }
                              title="Download Printable PDF ID Card"
                              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-line bg-paper px-2.5 py-1.5 text-xs font-semibold text-ink hover:border-forest"
                            >
                              {downloadingKey === `pdf-${member.memberId}` ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Download className="h-3.5 w-3.5 text-forest" />
                              )}
                              <span>PDF</span>
                            </button>

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleToggleQrStatus(member)}
                              title={
                                member.qrStatus === 'active'
                                  ? 'Deactivate QR Code'
                                  : 'Activate QR Code'
                              }
                              className="cursor-pointer rounded-lg border border-line bg-paper p-1.5 text-muted hover:border-forest hover:text-ink disabled:opacity-50"
                            >
                              {member.qrStatus === 'active' ? (
                                <ToggleRight className="h-4 w-4 text-forest" />
                              ) : (
                                <ToggleLeft className="h-4 w-4 text-amber-700" />
                              )}
                            </button>

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConfirmRegenMember(member)}
                              title="Regenerate QR Code (Invalidates old QR)"
                              className="cursor-pointer rounded-lg border border-line bg-paper p-1.5 text-muted hover:border-forest hover:text-forest disabled:opacity-50"
                            >
                              <RotateCw className="h-3.5 w-3.5" />
                            </button>

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => openEditModal(member)}
                              title="Edit Member Profile & Permissions"
                              className="cursor-pointer rounded-lg border border-line bg-paper p-1.5 text-muted hover:border-forest hover:text-ink disabled:opacity-50"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </button>

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConfirmDeleteMember(member)}
                              title="Remove Team Member"
                              className="cursor-pointer rounded-lg border border-line bg-paper p-1.5 text-rose-700 hover:border-rose-300 hover:bg-rose-50 disabled:opacity-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : (
        /* TAB 2: SCANNING HISTORY & REPORTS */
        <section className="overflow-hidden rounded-xl border border-line bg-card">
          <div className="border-b border-line bg-paper-deep/50 p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Filter className="h-4 w-4 text-forest" />
                <h2 className="text-sm font-bold text-ink">
                  Team Scanning History &amp; Exportable Reports
                </h2>
              </div>

              <button
                type="button"
                disabled={downloadingKey === 'history_csv'}
                onClick={() => void handleExportHistoryCsv()}
                className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-lg bg-forest px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
              >
                {downloadingKey === 'history_csv' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                )}
                <span>Export Excel / CSV Report</span>
              </button>
            </div>

            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              <input
                type="text"
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder="Search member, phone, ID, location..."
                className="rounded-lg border border-line bg-card px-3 py-2 text-xs text-ink focus:border-forest focus:outline-none"
              />

              <select
                aria-label="Filter logs by member"
                value={logMemberFilter}
                onChange={(e) => setLogMemberFilter(e.target.value)}
                className="cursor-pointer rounded-lg border border-line bg-card px-3 py-2 text-xs text-ink focus:border-forest focus:outline-none"
              >
                <option value="ALL">All Team Members</option>
                {members.map((m) => (
                  <option key={m.memberId} value={m.memberId}>
                    {m.fullName} ({m.memberId})
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter logs by category"
                value={logCategoryFilter}
                onChange={(e) => setLogCategoryFilter(e.target.value)}
                className="cursor-pointer rounded-lg border border-line bg-card px-3 py-2 text-xs text-ink focus:border-forest focus:outline-none"
              >
                <option value="ALL">All Access Categories</option>
                {allKnownCategories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter logs by scanning location"
                value={logLocationFilter}
                onChange={(e) => setLogLocationFilter(e.target.value)}
                className="cursor-pointer rounded-lg border border-line bg-card px-3 py-2 text-xs text-ink focus:border-forest focus:outline-none"
              >
                <option value="ALL">All Scanning Locations</option>
                {allKnownLocations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter logs by IN or OUT mode"
                value={logDirectionFilter}
                onChange={(e) =>
                  setLogDirectionFilter(
                    e.target.value as 'ALL' | TeamScanDirection
                  )
                }
                className="cursor-pointer rounded-lg border border-line bg-card px-3 py-2 text-xs text-ink focus:border-forest focus:outline-none"
              >
                <option value="ALL">All Scans</option>
                <option value="IN">Entry Scans</option>
                <option value="OUT">Old Exit Scans</option>
              </select>

              <select
                aria-label="Filter logs by verification status"
                value={logOutcomeFilter}
                onChange={(e) =>
                  setLogOutcomeFilter(e.target.value as 'ALL' | TeamScanOutcome)
                }
                className="cursor-pointer rounded-lg border border-line bg-card px-3 py-2 text-xs text-ink focus:border-forest focus:outline-none"
              >
                <option value="ALL">All Statuses</option>
                <option value="ACCESS_GRANTED">Green — Access Granted</option>
                <option value="ACCESS_DENIED">Red — Access Denied</option>
                <option value="INACTIVE_QR">Yellow — Inactive QR</option>
                <option value="INVALID_QR">Yellow — Invalid QR</option>
              </select>

              <input
                type="date"
                aria-label="From date"
                value={logDateFrom}
                onChange={(e) => setLogDateFrom(e.target.value)}
                className="rounded-lg border border-line bg-card px-3 py-2 text-xs text-ink focus:border-forest focus:outline-none"
              />

              <input
                type="date"
                aria-label="To date"
                value={logDateTo}
                onChange={(e) => setLogDateTo(e.target.value)}
                className="rounded-lg border border-line bg-card px-3 py-2 text-xs text-ink focus:border-forest focus:outline-none"
              />
            </div>
          </div>

          {historyLoading ? (
            <div className="flex items-center justify-center gap-2 py-14 text-sm text-muted">
              <Loader2 className="h-4 w-4 animate-spin text-forest" />
              <span>Loading scanning history...</span>
            </div>
          ) : historyLogs.length === 0 ? (
            <div className="p-12 text-center text-xs text-muted">
              No scanning records match the selected filters.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-line bg-paper-deep/60 text-[11px] font-semibold uppercase tracking-wider text-muted">
                  <tr>
                    <th className="px-4 py-3">Team Member</th>
                    <th className="px-4 py-3">Mode</th>
                    <th className="px-4 py-3">Scanning Location</th>
                    <th className="px-4 py-3">Access Categories</th>
                    <th className="px-4 py-3">Verification Result</th>
                    <th className="px-4 py-3">Date &amp; Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {historyLogs.map((log) => (
                    <tr key={log.scanId} className="hover:bg-paper-deep/30">
                      <td className="px-4 py-3.5">
                        <div className="flex items-center gap-2.5">
                          {log.memberPhotoUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={log.memberPhotoUrl}
                              alt={log.memberName || 'Team'}
                              className="h-9 w-9 shrink-0 rounded-lg border border-line object-cover"
                            />
                          ) : (
                            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-forest text-xs font-bold text-white">
                              {getInitials(log.memberName || 'JM')}
                            </div>
                          )}
                          <div>
                            <p className="text-left text-xs font-semibold text-ink">
                              {log.memberName || 'Unrecognized QR Token'}
                            </p>
                            <p className="text-left font-mono text-[11px] text-muted">
                              {log.memberId || 'UNKNOWN'}{' '}
                              {log.memberPhone ? `• ${log.memberPhone}` : ''}
                            </p>
                          </div>
                        </div>
                      </td>

                      <td className="px-4 py-3.5">
                        <span className="inline-flex items-center gap-1 rounded border border-line bg-paper px-2 py-0.5 font-mono text-[11px] font-bold text-ink">
                          {log.direction === 'IN' ? (
                            <ArrowDownLeft className="h-3 w-3 text-forest" />
                          ) : (
                            <ArrowUpRight className="h-3 w-3 text-muted" />
                          )}
                          {log.direction}
                        </span>
                      </td>

                      <td className="px-4 py-3.5 text-xs">
                        <div className="font-semibold text-ink">
                          {log.locationName}
                        </div>
                        <div className="font-mono text-[11px] text-muted">
                          {log.scannerName}
                        </div>
                      </td>

                      <td className="px-4 py-3.5">
                        <div className="flex max-w-xs flex-wrap gap-1">
                          {(log.matchedCategories.length > 0
                            ? log.matchedCategories
                            : log.memberCategories
                          ).map((cat) => (
                            <span
                              key={cat}
                              className="rounded border border-line bg-paper-deep px-1.5 py-0.5 text-[10px] font-semibold text-ink"
                            >
                              {cat}
                            </span>
                          ))}
                        </div>
                      </td>

                      <td className="px-4 py-3.5">
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-[10px] font-bold uppercase',
                            log.statusColor === 'GREEN'
                              ? 'border-forest/25 bg-forest-soft text-forest'
                              : log.statusColor === 'YELLOW'
                              ? 'border-amber-300 bg-amber-50 text-amber-900'
                              : 'border-rose-200 bg-rose-50 text-rose-800'
                          )}
                        >
                          {log.statusColor === 'GREEN' ? (
                            <CheckCircle2 className="h-3 w-3" />
                          ) : (
                            <XCircle className="h-3 w-3" />
                          )}
                          {log.scanOutcome.replace('_', ' ')}
                        </span>
                        {log.entryCountAfter !== null && (
                          <p className="mt-0.5 text-left font-mono text-[10px] text-muted">
                            Total entries: {log.entryCountAfter}
                          </p>
                        )}
                      </td>

                      <td className="px-4 py-3.5 font-mono text-xs text-muted">
                        {formatDateTime(log.timestamp)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* ADD / EDIT TEAM MEMBER MODAL */}
      {memberModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-ink/50 p-4"
        >
          <form
            onSubmit={handleSaveMember}
            className="my-auto max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-xl border border-line bg-card p-6 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-line pb-3.5">
              <div>
                <h2 className="text-lg font-bold text-ink">
                  {editingMember
                    ? `Edit Team Member (${editingMember.memberId})`
                    : 'Register Team Member & Generate QR ID'}
                </h2>
                <p className="text-left text-xs text-muted">
                  Jaymedia Management Pvt. Ltd. Official Crew Credential
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMemberModalOpen(false)}
                className="cursor-pointer rounded p-1 text-muted hover:bg-paper-deep hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              <ImageUploadField
                label="Team Member Profile Photo"
                hint="Upload a clear portrait photo for the member's QR ID card and gate scanner verification screen."
                value={formPhotoUrl}
                onChange={setFormPhotoUrl}
                aspectClassName="aspect-[4/3]"
              />

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="tm-fullname"
                    className="mb-1 block font-mono text-[10px] font-semibold uppercase tracking-wider text-muted"
                  >
                    Full Name *
                  </label>
                  <input
                    id="tm-fullname"
                    type="text"
                    required
                    value={formFullName}
                    onChange={(e) => setFormFullName(e.target.value)}
                    placeholder="Ramesh Adhikari"
                    className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-forest focus:bg-card focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="tm-phone"
                    className="mb-1 block font-mono text-[10px] font-semibold uppercase tracking-wider text-muted"
                  >
                    Contact Number *
                  </label>
                  <input
                    id="tm-phone"
                    type="text"
                    required
                    value={formPhone}
                    onChange={(e) => setFormPhone(e.target.value)}
                    placeholder="+977 9801234567"
                    className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-forest focus:bg-card focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="tm-role"
                    className="mb-1 block font-mono text-[10px] font-semibold uppercase tracking-wider text-muted"
                  >
                    Role / Department
                  </label>
                  <input
                    id="tm-role"
                    type="text"
                    value={formRoleTitle}
                    onChange={(e) => setFormRoleTitle(e.target.value)}
                    placeholder="Stage Production / VIP Coordinator"
                    className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-forest focus:bg-card focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="tm-email"
                    className="mb-1 block font-mono text-[10px] font-semibold uppercase tracking-wider text-muted"
                  >
                    Email (Optional)
                  </label>
                  <input
                    id="tm-email"
                    type="email"
                    value={formEmail}
                    onChange={(e) => setFormEmail(e.target.value)}
                    placeholder="crew@jaymediamanagement.com"
                    className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-forest focus:bg-card focus:outline-none"
                  />
                </div>
              </div>

              {/* Category-Based Access Assignment */}
              <div className="rounded-lg border border-line bg-paper-deep/70 p-3.5">
                <label className="block font-mono text-[10px] font-semibold uppercase tracking-wider text-muted">
                  Assigned Access Categories * (Select One or Multiple)
                </label>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {allKnownCategories.map((cat) => {
                    const selected = formCategories.some(
                      (c) => c.toLowerCase() === cat.toLowerCase()
                    );
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => toggleFormCategory(cat)}
                        className={cn(
                          'cursor-pointer rounded-md border px-2.5 py-1 text-xs font-semibold transition',
                          selected
                            ? 'border-forest bg-forest text-white'
                            : 'border-line bg-card text-muted hover:border-forest hover:text-ink'
                        )}
                      >
                        {cat}
                      </button>
                    );
                  })}
                </div>

                <div className="mt-3 flex gap-2">
                  <input
                    type="text"
                    value={customCatDraft}
                    onChange={(e) => setCustomCatDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddCustomCategory();
                      }
                    }}
                    placeholder="Add custom access category (e.g. Media Pit Access)"
                    className="flex-1 rounded-lg border border-line bg-card px-3 py-1.5 text-xs text-ink focus:border-forest focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleAddCustomCategory}
                    className="cursor-pointer rounded-lg border border-forest/30 bg-forest-soft px-3 py-1.5 text-xs font-semibold text-forest hover:border-forest"
                  >
                    + Add Custom
                  </button>
                </div>
              </div>
            </div>

            <div className="mt-6 flex justify-end gap-2.5 border-t border-line pt-4">
              <button
                type="button"
                disabled={savingMember}
                onClick={() => setMemberModalOpen(false)}
                className="cursor-pointer rounded-lg border border-line bg-paper px-4 py-2 text-xs font-semibold text-ink hover:bg-paper-deep"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingMember}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-forest px-5 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
              >
                {savingMember ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <QrCode className="h-3.5 w-3.5" />
                )}
                <span>
                  {editingMember
                    ? 'Save Profile & Permissions'
                    : 'Create Member & Generate QR'}
                </span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* DIGITAL QR ID CARD PREVIEW & PRINT MODAL */}
      {previewMember && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-ink/60 p-4"
        >
          <div className="my-auto w-full max-w-md rounded-2xl border border-line bg-card p-5 shadow-2xl">
            <div className="mb-4 flex items-center justify-between">
              <span className="font-mono text-[11px] font-bold uppercase tracking-wider text-forest">
                Digital &amp; Printable QR ID Card
              </span>
              <button
                type="button"
                onClick={() => setPreviewMember(null)}
                className="cursor-pointer rounded p-1 text-muted hover:bg-paper-deep hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Branded Jaymedia Management Pvt. Ltd. Card */}
            <div className="overflow-hidden rounded-xl border-2 border-forest/30 bg-white shadow-md">
              {/* Company Header */}
              <div className="border-b-4 border-gold bg-forest px-5 py-4 text-white">
                <div className="flex items-center gap-3">
                  <div className="flex h-11 w-14 shrink-0 items-center justify-center rounded-md border border-gold bg-white p-1">
                    <Image
                      src={siteConfig.logo}
                      alt="Jaymedia Management Pvt. Ltd."
                      width={52}
                      height={32}
                      className="h-7 w-auto object-contain"
                    />
                  </div>
                  <div>
                    <p className="text-left text-sm font-extrabold tracking-wide text-white">
                      JAYMEDIA MANAGEMENT PVT. LTD.
                    </p>
                    <p className="text-left font-mono text-[10px] font-semibold uppercase tracking-widest text-gold">
                      Official Team Access Credential
                    </p>
                  </div>
                </div>
              </div>

              {/* Member Identity Block */}
              <div className="p-5">
                <div className="flex items-center gap-3.5">
                  {previewMember.photoUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={previewMember.photoUrl}
                      alt={previewMember.fullName}
                      className="h-20 w-20 shrink-0 rounded-xl border-2 border-gold object-cover"
                    />
                  ) : (
                    <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-xl border-2 border-gold bg-forest text-xl font-bold text-white">
                      {getInitials(previewMember.fullName)}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded border border-forest/30 bg-forest-soft px-2 py-0.5 font-mono text-[11px] font-bold text-forest">
                        {previewMember.memberId}
                      </span>
                      <span
                        className={cn(
                          'rounded px-2 py-0.5 font-mono text-[10px] font-bold uppercase',
                          previewMember.qrStatus === 'active'
                            ? 'bg-emerald-50 text-emerald-800'
                            : 'bg-amber-100 text-amber-900'
                        )}
                      >
                        {previewMember.qrStatus}
                      </span>
                    </div>
                    <h3 className="mt-1 truncate text-lg font-bold text-ink">
                      {previewMember.fullName}
                    </h3>
                    <p className="text-left text-xs font-semibold text-gold-deep">
                      {previewMember.roleTitle || 'Working Team Crew'}
                    </p>
                    <p className="mt-1 font-mono text-xs text-ink">
                      {previewMember.phone}
                    </p>
                  </div>
                </div>

                {/* Access Categories Badges */}
                <div className="mt-4 border-t border-line pt-3">
                  <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-muted">
                    Authorized Access Categories
                  </p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {previewMember.accessCategories.map((cat) => (
                      <span
                        key={cat}
                        className="rounded border border-forest/25 bg-forest-soft px-2 py-0.5 text-[11px] font-bold text-forest"
                      >
                        {cat}
                      </span>
                    ))}
                  </div>
                </div>

                {/* Large Scannable QR */}
                <div className="mt-4 rounded-xl border border-line bg-paper-deep p-4 text-center">
                  {previewLoading ? (
                    <div className="flex h-44 items-center justify-center gap-2 text-xs text-muted">
                      <Loader2 className="h-4 w-4 animate-spin text-forest" />
                      <span>Rendering secure QR...</span>
                    </div>
                  ) : previewQrDataUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={previewQrDataUrl}
                      alt={`QR Code for ${previewMember.memberId}`}
                      className="mx-auto h-44 w-44 rounded-lg border border-line bg-white p-2"
                    />
                  ) : (
                    <p className="py-12 text-center text-xs text-rose-700">
                      QR preview unavailable.
                    </p>
                  )}
                  <p className="mt-2 text-center font-mono text-[10px] font-semibold uppercase tracking-wider text-muted">
                    {previewMember.memberId} • Multi-Entry Verified
                  </p>
                </div>
              </div>
            </div>

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPreviewMember(null)}
                className="cursor-pointer rounded-lg border border-line bg-paper px-3.5 py-2 text-xs font-semibold text-ink hover:bg-paper-deep"
              >
                Close
              </button>
              <button
                type="button"
                disabled={Boolean(downloadingKey)}
                onClick={() =>
                  void handleDownloadIdCardsPdf({
                    key: `modal-${previewMember.memberId}`,
                    query: `memberId=${encodeURIComponent(
                      previewMember.memberId
                    )}`,
                    fallbackFilename: `JAYMEDIA-ID-CARD-${previewMember.memberId}.pdf`,
                  })
                }
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-forest px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Download / Print PDF ID Card</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* REGENERATE QR CONFIRMATION MODAL */}
      {confirmRegenMember && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-line bg-card p-6 shadow-xl">
            <h3 className="text-base font-bold text-ink">
              Regenerate Team QR Code?
            </h3>
            <p className="mt-2 text-left text-xs leading-relaxed text-muted">
              This issues a new cryptographic QR code for{' '}
              <strong>{confirmRegenMember.fullName}</strong> (
              <code className="font-mono">{confirmRegenMember.memberId}</code>).
              Any previously printed or shared QR card will immediately show{' '}
              <strong>Yellow (Invalid QR Code)</strong> at scanners. Entry
              history is preserved.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmRegenMember(null)}
                className="cursor-pointer rounded-lg border border-line bg-paper px-4 py-2 text-xs font-semibold text-ink"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmRegenerateQr()}
                className="cursor-pointer rounded-lg bg-forest px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover"
              >
                Regenerate QR Now
              </button>
            </div>
          </div>
        </div>
      )}

      {/* DELETE TEAM MEMBER CONFIRMATION MODAL */}
      {confirmDeleteMember && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-line bg-card p-6 shadow-xl">
            <h3 className="text-base font-bold text-ink">
              Remove Team Member?
            </h3>
            <p className="mt-2 text-left text-xs leading-relaxed text-muted">
              Permanently remove <strong>{confirmDeleteMember.fullName}</strong>{' '}
              (<code className="font-mono">{confirmDeleteMember.memberId}</code>
              )? Their QR ID card will stop working immediately across all gates.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteMember(null)}
                className="cursor-pointer rounded-lg border border-line bg-paper px-4 py-2 text-xs font-semibold text-ink"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDeleteMember()}
                className="cursor-pointer rounded-lg bg-rose-700 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-800"
              >
                Delete Member
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
