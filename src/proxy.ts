import { NextResponse, type NextRequest } from 'next/server';

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (
    pathname !== '/Events-booking' &&
    pathname.toLowerCase() === '/events-booking'
  ) {
    const url = request.nextUrl.clone();
    url.pathname = '/Events-booking';
    return NextResponse.redirect(url, 307);
  }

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
    '/events-booking',
    '/Events-booking',
    '/admin/:path*',
    '/scanner/:path*',
    '/api/admin/:path*',
    '/api/scanner/:path*',
    '/api/bookings/:path*',
    '/api/tickets/:path*',
    '/api/payments/:path*',
  ],
};
