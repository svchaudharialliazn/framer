import { NextResponse } from 'next/server';

import { isFeatureEnabled } from '@/lib/flags';

export async function POST() {
  const enabled = await isFeatureEnabled('payments');
  if (!enabled) {
    return NextResponse.json(
      { error: { code: 'NOT_IMPLEMENTED', message: 'This endpoint is not yet available.' } },
      { status: 501 }
    );
  }

  // Once payments/teams ship, real v2 logic (e.g. team-scoped uploads,
  // webhook-driven batch processing) would go here.
}
