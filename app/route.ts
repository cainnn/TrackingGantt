import type { NextRequest } from 'next/server'

// Redirect before the shared layout mounts so /dashboard restores the session.
// The cookie is only a routing hint. The session API checks the actual grant.
export function GET(request: NextRequest) {
  const destination = request.cookies.get('token')?.value ? '/dashboard' : '/login'
  return new Response(null, {
    status: 307,
    headers: { Location: destination, 'Cache-Control': 'private, no-store' },
  })
}
