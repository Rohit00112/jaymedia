import { NextResponse, type NextRequest } from 'next/server';

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const response = NextResponse.next();

  if (
    pathname.startsWith('/admin') ||
    pathname.startsWith('/scanner') ||
    pathname.startsWith('/api/admin') ||
    pathname.startsWith('/api/scanner') ||
    pathname.startsWith('/api/bookings') ||
    pathname.startsWith('/api/tickets') ||
    pathname.startsWith('/api/payments')
  ) {
    response.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    response.headers.set('Cache-Control', 'no-store, max-age=0');
  }

  return response;
}

export const config = {
  matcher: [
    '/admin/:path*',
    '/scanner/:path*',
    '/api/admin/:path*',
    '/api/scanner/:path*',
    '/api/bookings/:path*',
    '/api/tickets/:path*',
    '/api/payments/:path*',
  ],
};
