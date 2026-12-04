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

  return NextResponse.next();
}

export const config = {
  matcher: ['/events-booking', '/Events-booking'],
};
