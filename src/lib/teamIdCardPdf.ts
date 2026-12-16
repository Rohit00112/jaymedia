import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveRawTokenForTeamMember } from '@/lib/ticketing/teamAccessRepository';
import type { TeamAccessMemberDocument } from '@/lib/ticketing/types';
import {
  buildTeamMemberIdCardsPdf,
  type TeamIdCardEntry,
  type TeamIdCardLayout,
} from '@/lib/teamIdCardPdfCore';

export type { TeamIdCardEntry, TeamIdCardLayout };

const TRUSTED_REMOTE_IMAGE_HOSTS = new Set([
  'firebasestorage.googleapis.com',
  'storage.googleapis.com',
]);

async function readLocalOrWorkerAsset(
  relativePublicPath: string,
  assetBaseUrl?: string
): Promise<Uint8Array | null> {
  const cleanRel = relativePublicPath.replace(/^\/+/, '');
  const publicRoot = path.resolve(process.cwd(), 'public');
  const resolvedLocal = path.resolve(publicRoot, cleanRel);

  // Enforce strict containment inside `public/` to prevent path traversal
  if (resolvedLocal.startsWith(publicRoot + path.sep)) {
    try {
      const bytes = await fs.readFile(resolvedLocal);
      return new Uint8Array(bytes);
    } catch {
      // Fallback to Cloudflare ASSETS or HTTP origin
    }
  }

  try {
    const cfMod = await import('@opennextjs/cloudflare');
    const ctx = await cfMod.getCloudflareContext({ async: true });
    const env = ctx?.env as
      | { ASSETS?: { fetch: (input: RequestInfo | URL) => Promise<Response> } }
      | undefined;
    if (env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
      const res = await env.ASSETS.fetch(`https://assets.local/${cleanRel}`);
      if (res.ok) {
        return new Uint8Array(await res.arrayBuffer());
      }
    }
  } catch {
    // Not in Cloudflare Workers runtime
  }

  const base = (assetBaseUrl || process.env.NEXT_PUBLIC_SITE_URL || '')
    .trim()
    .replace(/\/+$/, '');
  if (base && /^https?:\/\//i.test(base)) {
    try {
      const res = await fetch(`${base}/${cleanRel}`);
      if (res.ok) {
        return new Uint8Array(await res.arrayBuffer());
      }
    } catch {
      // Ignore fetch failure
    }
  }

  return null;
}

async function fetchMemberPhotoBytes(
  photoUrl: string,
  assetBaseUrl?: string
): Promise<Uint8Array | null> {
  const trimmed = (photoUrl || '').trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return readLocalOrWorkerAsset(trimmed, assetBaseUrl);
  }

  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol === 'https:' &&
      TRUSTED_REMOTE_IMAGE_HOSTS.has(parsed.hostname.toLowerCase())
    ) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4500);
      try {
        const res = await fetch(parsed.toString(), {
          signal: controller.signal,
        });
        if (res.ok) {
          return new Uint8Array(await res.arrayBuffer());
        }
      } finally {
        clearTimeout(timer);
      }
    }
  } catch {
    // Fallback to monogram avatar
  }

  return null;
}

/**
 * Generates official Jaymedia Management Pvt. Ltd. Team QR ID Cards in vector PDF format.
 * - Single team member (`layout = 'auto'` and `members.length === 1`): 1 digital/badge page (`300 x 460` pt)
 * - Multiple team members (`members.length > 1` or `layout = 'a4_4up'`): 4 ID cards per A4 portrait sheet (`2 x 2`)
 */
export async function generateTeamMemberIdCardsPdf(
  members: TeamAccessMemberDocument[],
  options?: {
    assetBaseUrl?: string;
    layout?: TeamIdCardLayout;
  }
): Promise<Uint8Array> {
  const entries: TeamIdCardEntry[] = members.map((member) => ({
    member,
    rawToken: resolveRawTokenForTeamMember(member),
  }));

  return buildTeamMemberIdCardsPdf(entries, {
    loadAssetBytes: (rel) => readLocalOrWorkerAsset(rel, options?.assetBaseUrl),
    loadMemberPhotoBytes: (photoUrl) =>
      fetchMemberPhotoBytes(photoUrl, options?.assetBaseUrl),
    layout: options?.layout,
  });
}
