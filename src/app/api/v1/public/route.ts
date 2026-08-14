import { NextResponse } from 'next/server';

import { isFeatureEnabled } from '@/lib/flags';

export async function GET() {
  const enabled = await isFeatureEnabled('public_api');
  if (!enabled) {
    return NextResponse.json(
      { error: { code: 'NOT_IMPLEMENTED', message: 'The public API is not yet available.' } },
      { status: 501 }
    );
  }

  // Once the public API ships, API-key-based third-party access (auth,
  // rate limiting, versioned response shapes) would go here.
}
