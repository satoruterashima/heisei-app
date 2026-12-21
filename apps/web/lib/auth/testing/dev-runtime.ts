// Local development with test accounts. Never part of a production build.
// The token "test-user:<name>:<nonce>" signs in as that test account. The nonce
// makes each credential unique, because a credential is accepted only once.

import { sessionConfig } from '../config';
import type { SessionNamespaces } from '../session-core';
import { SessionService } from '../session-service';
import { createFakeProvider, memoryAccounts } from './fake-provider';
import { memoryStores } from './memory-stores';

type Dev = Awaited<ReturnType<typeof build>>;

async function build() {
  const fake = await createFakeProvider();
  const provider = {
    ...fake.provider,
    async verifySignIn(credential: { token: string }) {
      const name = /^test-user:([a-z0-9-]{1,32}):[0-9a-f-]{36}$/u.exec(credential.token)?.[1];
      return fake.provider.verifySignIn({
        token: name ? await fake.issueToken(name, { email_verified: true }) : credential.token,
      });
    },
  };
  return { provider, accounts: memoryAccounts().directory, memory: memoryStores().namespaces };
}

const globals = globalThis as typeof globalThis & { __HEISEI_DEV_AUTH__?: Promise<Dev> };

export async function devSessionService(namespaces: SessionNamespaces | undefined): Promise<SessionService> {
  const dev = await (globals.__HEISEI_DEV_AUTH__ ??= build());
  return new SessionService(namespaces ?? dev.memory, dev.provider, dev.accounts, sessionConfig());
}
