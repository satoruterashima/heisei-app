import type { NextRequest } from 'next/server';

import { exchangeCredential } from '@/lib/auth/http';

export async function POST(request: NextRequest) {
  return exchangeCredential(request, 'register');
}
