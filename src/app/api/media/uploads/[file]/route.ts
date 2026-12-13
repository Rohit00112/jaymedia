import { NextResponse } from 'next/server';
import { promises as fs } from 'fs';
import path from 'path';

/**
 * Serves admin-uploaded images from `public/uploads` at runtime.
 *
 * `next start` only serves `public/` files that existed at build time, so
 * images uploaded afterwards (team member photos, posters) would 404.
 * `next.config.ts` adds a `fallback` rewrite `/uploads/:file -> /api/media/uploads/:file`
 * so build-time files stay static and new uploads are streamed from here.
 */

const UPLOADS_DIR = path.join(process.cwd(), 'public', 'uploads');
const SAFE_FILE_NAME = /^[a-z0-9][a-z0-9._-]{0,120}\.(jpg|jpeg|png|webp|avif)$/i;

const CONTENT_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
};

function notFound() {
  return new NextResponse('Not found', {
    status: 404,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ file: string }> }
) {
  const { file } = await params;
  const fileName = decodeURIComponent(file || '');

  if (!SAFE_FILE_NAME.test(fileName) || fileName.includes('..')) {
    return notFound();
  }

  const absolute = path.resolve(UPLOADS_DIR, fileName);
  if (path.dirname(absolute) !== UPLOADS_DIR) {
    return notFound();
  }

  try {
    const data = await fs.readFile(absolute);
    const ext = path.extname(fileName).toLowerCase();
    return new NextResponse(new Uint8Array(data), {
      status: 200,
      headers: {
        'Content-Type': CONTENT_TYPES[ext] || 'application/octet-stream',
        'Content-Length': String(data.byteLength),
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    return notFound();
  }
}
