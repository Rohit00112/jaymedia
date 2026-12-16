'use client';

import {
  buildTeamMemberIdCardsPdf,
  type TeamIdCardEntry,
  type TeamIdCardLayout,
} from '@/lib/teamIdCardPdfCore';

const TRUSTED_REMOTE_IMAGE_HOSTS = new Set([
  'firebasestorage.googleapis.com',
  'storage.googleapis.com',
]);

const browserTeamAssetCache = new Map<string, Promise<Uint8Array | null>>();

function loadTeamPublicAssetInBrowser(
  relativePublicPath: string
): Promise<Uint8Array | null> {
  const cleanRel = relativePublicPath.replace(/^\/+/, '');
  const existing = browserTeamAssetCache.get(cleanRel);
  if (existing) return existing;

  const promise = fetch(`/${cleanRel}`, { cache: 'force-cache' })
    .then(async (res) => {
      if (!res.ok) return null;
      return new Uint8Array(await res.arrayBuffer());
    })
    .catch(() => null);

  browserTeamAssetCache.set(cleanRel, promise);
  return promise;
}

async function loadTeamPhotoInBrowser(
  photoUrl: string
): Promise<Uint8Array | null> {
  const trimmed = (photoUrl || '').trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    try {
      const res = await fetch(trimmed, { cache: 'force-cache' });
      if (res.ok) return new Uint8Array(await res.arrayBuffer());
    } catch {
      return null;
    }
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol === 'https:' &&
      TRUSTED_REMOTE_IMAGE_HOSTS.has(parsed.hostname.toLowerCase())
    ) {
      const res = await fetch(parsed.toString());
      if (res.ok) return new Uint8Array(await res.arrayBuffer());
    }
  } catch {
    // Fallback to initials avatar if remote photo blocks CORS
  }

  return null;
}

export async function generateTeamMemberIdCardsPdfInBrowser(
  entries: TeamIdCardEntry[],
  options?: { layout?: TeamIdCardLayout }
): Promise<Uint8Array> {
  return buildTeamMemberIdCardsPdf(entries, {
    loadAssetBytes: loadTeamPublicAssetInBrowser,
    loadMemberPhotoBytes: loadTeamPhotoInBrowser,
    layout: options?.layout,
  });
}
