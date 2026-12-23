// The SMS verification service for the current runtime.
//
// There is no real sender: the provider, its budget, the limits and the countries are not
// approved yet. So outside local test runs (HEISEI_TEST_AUTH=1, never in a production build)
// this returns null and the routes answer "unavailable" without sending anything. The test
// branch is removed from production output by the bundler, like the test authentication.

import type { SmsVerificationService } from '@heisei/auth/sms-verification';

export async function phoneVerification(): Promise<SmsVerificationService | null> {
  if (process.env.NODE_ENV !== 'production' && process.env.HEISEI_TEST_AUTH === '1') {
    const { devMockPhone } = await import('./testing/dev-runtime');
    return (await devMockPhone()).service;
  }
  return null;
}
