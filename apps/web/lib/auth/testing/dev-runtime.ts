// Local development with test accounts. Never part of a production build.
// The token "test-user:<name>:<nonce>" signs in as that test account. The nonce
// makes each credential unique, because a credential is accepted only once.

import { sessionConfig } from '../config';
import type { SessionNamespaces } from '../session-core';
import { SessionService } from '../session-service';
import { createFakeProvider, memoryAccounts } from './fake-provider';
import { memoryStores } from './memory-stores';
import { createMockIdp } from './mock-idp';
import { createMockPhoneService } from './mock-phone';

type Dev = Awaited<ReturnType<typeof build>>;

async function build() {
  const fake = await createFakeProvider();
  const idp = createMockIdp(fake.issueToken);
  const provider = {
    ...fake.provider,
    async verifySignIn(credential: { token: string }) {
      const name = /^test-user:([a-z0-9-]{1,32}):[0-9a-f-]{36}$/u.exec(credential.token)?.[1];
      return fake.provider.verifySignIn({
        token: name ? await fake.issueToken(name, { email_verified: true }) : credential.token,
      });
    },
    async sendVerificationEmail(idToken: string) {
      await idp.handle('sendOobCode', { requestType: 'VERIFY_EMAIL', idToken });
    },
    async sendPasswordReset(email: string) {
      await idp.handle('sendOobCode', { requestType: 'PASSWORD_RESET', email });
    },
  };
  const memoryAccount = memoryAccounts();
  const phone = createMockPhoneService({
    outbox: idp.outbox,
    onVerified: (accountId) => memoryAccount.grantEvidence(accountId, 'phone_verified'),
  });
  return { provider, accounts: memoryAccount.directory, memory: memoryStores().namespaces, idp, phone };
}

const globals = globalThis as typeof globalThis & { __HEISEI_DEV_AUTH__?: Promise<Dev> };

/** The mock Firebase REST endpoints and outbox, for the local test routes only. */
export async function devMockIdp() {
  const dev = await (globals.__HEISEI_DEV_AUTH__ ??= build());
  return dev.idp;
}

/** The mock SMS verification, for the local test routes only. */
export async function devMockPhone() {
  const dev = await (globals.__HEISEI_DEV_AUTH__ ??= build());
  return dev.phone;
}

export async function devSessionService(namespaces: SessionNamespaces | undefined): Promise<SessionService> {
  const dev = await (globals.__HEISEI_DEV_AUTH__ ??= build());
  return new SessionService(namespaces ?? dev.memory, dev.provider, dev.accounts, sessionConfig());
}
