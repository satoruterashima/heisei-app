import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { AccessPolicyService, authMiddleware, authorize, isAccessOperation, optionalAuthMiddleware, type AccessPolicyInput, type AuthMiddlewareOptions, type AuthVariables, getAuth, getOptionalAuth } from '@heisei/auth';
import type { JwtVerifier } from '@heisei/auth';
import { AccountConflictError, DatabaseIdentityLoader, EvidenceRejectedError, PostgresAccountRegistry, PostgresBlockMutationStore, PostgresBlockRelationStore, PostgresIdentityRecordStore, PostgresProfileStore, PostgresProviderRevocationStore, ReportRepository, prepareReportPayload, type AccountRegistry, type BlockMutationStore, type ProfileRecord, type ProfileStore, type ReportStaffReader, type TrustedPostgresExecutor } from '@heisei/database';
import { createQuotaReservationId, QuotaCoordinator, verifiedQuotaActorFromIdentity, type CoordinatorResult, type ReportOutcome, type ReconciliationEvidence, type VerifiedQuotaActor } from '@heisei/domain';
import { parseAndValidateReportPayload, REPORT_MAX_BODY_BYTES, validateIdempotencyKey, type ValidatedReportPayload } from '@heisei/validation';
import { updateProfileSchema } from '@heisei/validation';

export type DatabaseApiOptions = {
  verifier: JwtVerifier;
  executor: TrustedPostgresExecutor;
  reportRepository?: ReportRepositoryPort;
  reportQuota?: ReportQuotaBoundary;
  reportStaffReader?: ReportStaffReader;
  allowedOrigins?: readonly string[];
  /** Test seam; the database wiring always uses PostgresAccountRegistry. */
  accountRegistry?: AccountRegistry;
  /** Test seam; the database wiring always uses PostgresProviderRevocationStore. */
  providerRevocations?: ProviderRevocationRequester;
};

/** Records a durable request to revoke the provider side of every identity of an account. */
export type ProviderRevocationRequester = Pick<PostgresProviderRevocationStore, 'request'>;

export type ReportRepositoryPort = Pick<ReportRepository, 'createReport'> & { prepareReconciliationEvidence?: ReportRepository['prepareReconciliationEvidence'] };

export type ReportQuotaBoundary = {
  recordRequest(actor: VerifiedQuotaActor): Promise<CoordinatorResult<'allowed' | 'rate_limited'>>;
  reserveAdmission(actor: VerifiedQuotaActor, reservationId: Parameters<QuotaCoordinator['reserveAdmission']>[1], evidence?: Parameters<QuotaCoordinator['reserveAdmission']>[2]): Promise<CoordinatorResult<'reserved' | 'replayed' | 'idempotency_conflict' | 'rate_limited'>>;
  beginSave(actor: VerifiedQuotaActor, reservationId: Parameters<QuotaCoordinator['beginSave']>[1]): Promise<CoordinatorResult<'started' | 'replayed' | 'uncertain' | 'unavailable'>>;
  finalize(actor: VerifiedQuotaActor, reservationId: Parameters<QuotaCoordinator['finalize']>[1], outcome: ReportOutcome): Promise<CoordinatorResult<'committed' | 'cancelled' | 'uncertain' | 'replayed' | 'idempotency_conflict' | 'unavailable'>>;
};

export type ApiOptions = {
  auth?: AuthMiddlewareOptions;
  accessPolicy?: AccessPolicyService;
  loadBlockRelation?: (actorUserId: string, targetUserId: string) => Promise<{ blockedByActor: boolean; blockedByTarget: boolean } | null>;
  /** Trusted server-side checks; never populated from request query parameters. */
  approveRelationship?: (actorUserId: string, targetUserId: string) => Promise<boolean>;
  approvePrerequisites?: (actorUserId: string, operation: string) => Promise<boolean>;
  approveScope?: (actorUserId: string, operation: string) => Promise<boolean>;
  profileStore?: ProfileStore;
  blockStore?: BlockMutationStore;
  reportRepository?: ReportRepositoryPort;
  reportQuota?: ReportQuotaBoundary;
  /** Optional local-only metadata reader; it never decrypts or mutates reports. */
  reportStaffReader?: ReportStaffReader;
  /** Browser origins allowed by CORS. Empty (the default) allows no cross-origin reads. */
  allowedOrigins?: readonly string[];
  /** Registers an account for a verified external identity. */
  accountRegistry?: AccountRegistry;
  providerRevocations?: ProviderRevocationRequester;
};

export function createApiApp(authOrOptions?: AuthMiddlewareOptions | ApiOptions) {
  const app = new Hono<{ Variables: AuthVariables }>();

  // CORS only tells browsers who may read responses; authorization stays with
  // the bearer token and the access policy. Server-to-server callers (the web
  // BFF) and native clients send no Origin and are unaffected.
  const allowedOrigins = new Set(((authOrOptions as ApiOptions | undefined)?.allowedOrigins ?? []).filter(isAllowableOrigin));
  app.use('*', cors({
    origin: (origin) => (allowedOrigins.has(origin) ? origin : null),
    allowHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key'],
    allowMethods: ['GET', 'HEAD', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  }));

  app.get('/health', (c) => {
    return c.json({
      status: 'ok',
      service: 'HEISEI API',
      timestamp: new Date().toISOString(),
    });
  });

  const candidate = authOrOptions as (AuthMiddlewareOptions & ApiOptions) | undefined;
  const legacyAuth = candidate && 'verifier' in candidate
    && !('auth' in candidate || 'accessPolicy' in candidate || 'loadBlockRelation' in candidate || 'approveRelationship' in candidate || 'approvePrerequisites' in candidate || 'approveScope' in candidate || 'profileStore' in candidate || 'blockStore' in candidate || 'reportRepository' in candidate || 'reportQuota' in candidate || 'reportStaffReader' in candidate || 'allowedOrigins' in candidate);
  const options: ApiOptions = legacyAuth
    ? { auth: candidate }
    : (candidate && 'verifier' in candidate
      ? { ...candidate, auth: { verifier: candidate.verifier, identityLoader: candidate.identityLoader } }
      : (candidate ?? {}));
  const middlewareOptions: AuthMiddlewareOptions = options.auth ?? {
    verifier: { verify: async () => { throw new Error('Authentication is not configured'); } },
    identityLoader: { load: async () => null },
  };
  app.use('/api/v1/session', authMiddleware(middlewareOptions));
  app.get('/api/v1/session', (c) => {
    const { identity, claims } = getAuth(c);
    const requestId = crypto.randomUUID();
    return c.json({
      data: {
        session: {
          userId: identity.userId,
          authLevel: identity.authLevel,
          membership: identity.membership,
          roles: identity.roles,
          status: identity.status,
          expiresAt: new Date(claims.exp * 1000).toISOString(),
        },
      },
      requestId,
    }, 200, { 'Cache-Control': 'no-store', 'X-Request-ID': requestId });
  });

  // The caller has a valid token but no account yet, so this route verifies the
  // token itself. Issuer and subject come only from the verified claims; the
  // request body is never read.
  app.post('/api/v1/account/register', async (c) => {
    const requestId = crypto.randomUUID();
    const headers = { 'Cache-Control': 'no-store', 'X-Request-ID': requestId };
    const registry = options.accountRegistry;
    if (!registry) return c.json({ error: { code: 'unavailable', message: 'Registration is not available' }, requestId }, 503, headers);
    const token = /^Bearer\s+([^\s]+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
    let claims;
    try {
      claims = token ? await middlewareOptions.verifier.verify(token) : null;
    } catch {
      claims = null;
    }
    if (!claims || !claims.iss || !claims.sub) return c.json({ error: { code: 'unauthorized', message: 'Authentication failed' }, requestId }, 401, headers);
    try {
      const account = await registry.register(claims.iss, claims.sub, claims.emailVerified === true);
      return c.json({ data: { account }, requestId }, account.created ? 201 : 200, headers);
    } catch (error) {
      if (error instanceof AccountConflictError) return c.json({ error: { code: 'identity_conflict', message: 'The identity cannot be registered' }, requestId }, 409, headers);
      return c.json({ error: { code: 'unavailable', message: 'Registration failed' }, requestId }, 503, headers);
    }
  });

  // Records what a verified token proves (the email state) and recomputes the level from the
  // evidence. Issuer, subject, the email state and both times come only from the verified claims;
  // the body is never read, so no level, flag or identity can be supplied by a client.
  app.post('/api/v1/account/evidence', async (c) => {
    const requestId = crypto.randomUUID();
    const headers = { 'Cache-Control': 'no-store', 'X-Request-ID': requestId };
    const registry = options.accountRegistry;
    if (!registry?.syncEvidence) return c.json({ error: { code: 'unavailable', message: 'Evidence sync is not available' }, requestId }, 503, headers);
    const token = /^Bearer\s+([^\s]+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
    let claims;
    try {
      claims = token ? await middlewareOptions.verifier.verify(token) : null;
    } catch {
      claims = null;
    }
    if (!claims || !claims.iss || !claims.sub || typeof claims.iat !== 'number' || typeof claims.authTime !== 'number') {
      return c.json({ error: { code: 'unauthorized', message: 'Authentication failed' }, requestId }, 401, headers);
    }
    try {
      const result = await registry.syncEvidence(claims.iss, claims.sub, claims.emailVerified === true, claims.iat, claims.authTime);
      return c.json({ data: { authLevel: result.authLevel, applied: result.applied }, requestId }, 200, headers);
    } catch (error) {
      if (error instanceof EvidenceRejectedError) {
        const status = error.reason === 'identity_not_found' ? 404 : 403;
        return c.json({ error: { code: error.reason, message: 'The evidence was not accepted' }, requestId }, status, headers);
      }
      return c.json({ error: { code: 'unavailable', message: 'Evidence sync failed' }, requestId }, 503, headers);
    }
  });

  // "I am 18 or older". A declaration, not an age verification: it never writes age_verified
  // and never reaches level 3. Needs a signed-in account with verified email.
  app.use('/api/v1/account/age-declaration', authMiddleware(middlewareOptions));
  app.post('/api/v1/account/age-declaration', async (c) => {
    const { identity } = getAuth(c);
    const requestId = crypto.randomUUID();
    const headers = { 'Cache-Control': 'no-store', 'X-Request-ID': requestId };
    const registry = options.accountRegistry;
    if (!registry?.declareAge) return c.json({ error: { code: 'unavailable', message: 'Declaration is not available' }, requestId }, 503, headers);
    const body = (await c.req.json().catch(() => null)) as { over18?: unknown } | null;
    if (!body || typeof body !== 'object' || typeof body.over18 !== 'boolean' || Object.keys(body).length !== 1) {
      return c.json({ error: { code: 'invalid_request', message: 'Invalid request' }, requestId }, 400, headers);
    }
    // Nothing is recorded for "no"; what happens to such an account is not decided yet.
    if (!body.over18) return c.json({ error: { code: 'declaration_not_accepted', message: 'The declaration was not accepted' }, requestId }, 422, headers);
    try {
      const authLevel = await registry.declareAge(identity.userId);
      return c.json({ data: { authLevel }, requestId }, 200, headers);
    } catch (error) {
      if (error instanceof EvidenceRejectedError) return c.json({ error: { code: error.reason, message: 'The declaration was not accepted' }, requestId }, 403, headers);
      return c.json({ error: { code: 'unavailable', message: 'Declaration failed' }, requestId }, 503, headers);
    }
  });

  // What the account holds, for the account screen. The account id comes from the verified identity.
  app.use('/api/v1/account/verification-status', authMiddleware(middlewareOptions));
  app.get('/api/v1/account/verification-status', async (c) => {
    const { identity } = getAuth(c);
    const requestId = crypto.randomUUID();
    const headers = { 'Cache-Control': 'no-store', 'X-Request-ID': requestId };
    const registry = options.accountRegistry;
    if (!registry?.evidenceKinds) return c.json({ error: { code: 'unavailable', message: 'Status is not available' }, requestId }, 503, headers);
    try {
      return c.json({ data: { authLevel: identity.authLevel, evidence: await registry.evidenceKinds(identity.userId) }, requestId }, 200, headers);
    } catch {
      return c.json({ error: { code: 'unavailable', message: 'Status failed' }, requestId }, 503, headers);
    }
  });

  // "Log out everywhere": records, durably, that the provider side of this account's identities must
  // be revoked. The identities come from the database, never from the caller. Repeating is safe.
  app.use('/api/v1/account/provider-revocation', authMiddleware(middlewareOptions));
  app.post('/api/v1/account/provider-revocation', async (c) => {
    const { identity } = getAuth(c);
    const requestId = crypto.randomUUID();
    const headers = { 'Cache-Control': 'no-store', 'X-Request-ID': requestId };
    if (!options.providerRevocations) return c.json({ error: { code: 'unavailable', message: 'Revocation ledger is not available' }, requestId }, 503, headers);
    try {
      const recorded = await options.providerRevocations.request(identity.userId, new Date());
      return c.json({ data: { recorded: recorded.length }, requestId }, 202, headers);
    } catch {
      return c.json({ error: { code: 'unavailable', message: 'Revocation could not be recorded' }, requestId }, 503, headers);
    }
  });

  app.use('/api/v1/profile', authMiddleware(middlewareOptions));
  app.get('/api/v1/profile', async (c) => {
    const { identity, claims } = getAuth(c);
    const requestId = crypto.randomUUID();
    const decision = authorize({ context: { identity, claims }, request: { minimumAuthLevel: 1 } });
    if (!decision.allowed) {
      return c.json({ error: { code: 'forbidden', message: 'Profile access is not allowed' }, requestId }, 403, { 'Cache-Control': 'no-store', 'X-Request-ID': requestId });
    }
    if (!options.profileStore) {
      return c.json({ error: { code: 'service_unavailable', message: 'Profile storage is not configured' }, requestId }, 503, { 'Cache-Control': 'no-store', 'X-Request-ID': requestId });
    }
    let profile: ProfileRecord | null;
    try {
      profile = await options.profileStore.findOwn(identity.userId);
    } catch {
      return c.json({ error: { code: 'internal_error', message: 'Profile lookup failed' }, requestId }, 500, { 'Cache-Control': 'no-store', 'X-Request-ID': requestId });
    }
    if (!profile || profile.userId !== identity.userId) return c.json({ error: { code: 'not_found', message: 'Profile not found' }, requestId }, 404, { 'Cache-Control': 'no-store', 'X-Request-ID': requestId });
    return c.json({ data: { profile: safeProfile(profile) }, requestId }, 200, { 'Cache-Control': 'no-store', 'X-Request-ID': requestId });
  });
  app.patch('/api/v1/profile', async (c) => {
    const { identity, claims } = getAuth(c);
    const requestId = crypto.randomUUID();
    const decision = authorize({ context: { identity, claims }, request: { minimumAuthLevel: 1 } });
    if (!decision.allowed) {
      return c.json({ error: { code: 'forbidden', message: 'Profile update is not allowed' }, requestId }, 403);
    }
    if (!options.profileStore) {
      return c.json({ error: { code: 'service_unavailable', message: 'Profile storage is not configured' }, requestId }, 503);
    }
    const contentType = c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase();
    if (contentType !== 'application/json') {
      return c.json({ error: { code: 'invalid_request', message: 'JSON Content-Type required' }, requestId }, 415, { 'Cache-Control': 'no-store' });
    }
    let body: unknown;
    try {
      body = await readLimitedProfileJson(c.req.raw, 8192);
    } catch (error) {
      if (error instanceof ProfileRequestTooLarge) {
        return c.json({ error: { code: 'invalid_request', message: 'Profile request too large' }, requestId }, 413, { 'Cache-Control': 'no-store' });
      }
      return c.json({ error: { code: 'invalid_request', message: 'Valid JSON body is required' }, requestId }, 400, { 'Cache-Control': 'no-store' });
    }
    const parsed = updateProfileSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'validation_failed', message: 'Profile fields are invalid' }, requestId }, 422);
    }
    try {
      const profile = await options.profileStore.updateOwn(identity.userId, parsed.data, requestId);
      if (profile.userId !== identity.userId) throw new Error('Unexpected profile owner');
      return c.json({ data: { profile: safeProfile(profile) }, requestId }, 200, { 'Cache-Control': 'no-store', 'X-Request-ID': requestId });
    } catch {
      // ProfileStore must update and audit in one transaction. Any audit or DB
      // failure is intentionally opaque and cannot produce an update success.
      return c.json({ error: { code: 'internal_error', message: 'Profile update failed' }, requestId }, 500);
    }
  });

  app.use('/api/v1/blocks', authMiddleware(middlewareOptions));
  app.use('/api/v1/blocks/*', authMiddleware(middlewareOptions));
  app.post('/api/v1/blocks', async (c) => {
    const { identity, claims } = getAuth(c);
    const requestId = crypto.randomUUID();
    const decision = authorize({ context: { identity, claims }, request: { minimumAuthLevel: 2 } });
    if (!decision.allowed) return c.json({ error: { code: 'forbidden', message: 'Block operation is not allowed' }, requestId }, 403, { 'Cache-Control': 'no-store', 'X-Request-ID': requestId });
    if (!options.blockStore) return c.json({ error: { code: 'service_unavailable', message: 'Block storage is not configured' }, requestId }, 503);
    if (c.req.header('content-type')?.trim().toLowerCase() !== 'application/json') {
      return c.json({ error: { code: 'invalid_request', message: 'JSON Content-Type required' }, requestId }, 415, { 'Cache-Control': 'no-store', 'X-Request-ID': requestId });
    }
    let body: unknown;
    try {
      body = await readLimitedJson(c.req.raw, 8192);
    } catch (error) {
      const status = error instanceof RequestTooLarge ? 413 : 400;
      return c.json({ error: { code: 'invalid_request', message: status === 413 ? 'Block request too large' : 'Valid JSON body is required' }, requestId }, status, { 'Cache-Control': 'no-store', 'X-Request-ID': requestId });
    }
    const actorUserId = normalizeUuid(identity.userId);
    const targetUserId = isStrictBlockBody(body) ? normalizeUuid(body.targetUserId) : null;
    if (!actorUserId || !targetUserId || targetUserId === actorUserId) return c.json({ error: { code: 'validation_failed', message: 'Block target is invalid' }, requestId }, 422, { 'Cache-Control': 'no-store', 'X-Request-ID': requestId });
    try {
      await options.blockStore.blockOwn(actorUserId, targetUserId, requestId);
      return c.json({ data: { accepted: true }, requestId }, 202, { 'Cache-Control': 'no-store', 'X-Request-ID': requestId });
    } catch {
      return c.json({ error: { code: 'internal_error', message: 'Block operation failed' }, requestId }, 500, { 'Cache-Control': 'no-store', 'X-Request-ID': requestId });
    }
  });

  app.delete('/api/v1/blocks/by-target/:targetUserId', async (c) => {
    const { identity, claims } = getAuth(c);
    const requestId = crypto.randomUUID();
    const decision = authorize({ context: { identity, claims }, request: { minimumAuthLevel: 2 } });
    if (!decision.allowed) return c.json({ error: { code: 'forbidden', message: 'Block operation is not allowed' }, requestId }, 403, { 'Cache-Control': 'no-store', 'X-Request-ID': requestId });
    if (!options.blockStore) return c.json({ error: { code: 'service_unavailable', message: 'Block storage is not configured' }, requestId }, 503);
    const actorUserId = normalizeUuid(identity.userId);
    const targetUserId = normalizeUuid(c.req.param('targetUserId'));
    if (!actorUserId || !targetUserId) return c.json({ error: { code: 'invalid_request', message: 'Target user id is invalid' }, requestId }, 400, { 'Cache-Control': 'no-store', 'X-Request-ID': requestId });
    try {
      await options.blockStore.unblockTargetOwn(actorUserId, targetUserId, requestId);
      return c.json({ data: { accepted: true }, requestId }, 202, { 'Cache-Control': 'no-store', 'X-Request-ID': requestId });
    } catch {
      return c.json({ error: { code: 'internal_error', message: 'Block operation failed' }, requestId }, 500, { 'Cache-Control': 'no-store', 'X-Request-ID': requestId });
    }
  });

  app.delete('/api/v1/blocks/:id', async (c) => {
    const { identity, claims } = getAuth(c);
    const requestId = crypto.randomUUID();
    const decision = authorize({ context: { identity, claims }, request: { minimumAuthLevel: 2 } });
    if (!decision.allowed) return c.json({ error: { code: 'forbidden', message: 'Block operation is not allowed' }, requestId }, 403, { 'Cache-Control': 'no-store', 'X-Request-ID': requestId });
    if (!options.blockStore) return c.json({ error: { code: 'service_unavailable', message: 'Block storage is not configured' }, requestId }, 503);
    const actorUserId = normalizeUuid(identity.userId);
    const blockId = normalizeUuid(c.req.param('id'));
    if (!actorUserId || !blockId) return c.json({ error: { code: 'invalid_request', message: 'Block id is invalid' }, requestId }, 400, { 'Cache-Control': 'no-store', 'X-Request-ID': requestId });
    try {
      await options.blockStore.unblockOwn(actorUserId, blockId, requestId);
      return c.json({ data: { accepted: true }, requestId }, 202, { 'Cache-Control': 'no-store', 'X-Request-ID': requestId });
    } catch {
      return c.json({ error: { code: 'internal_error', message: 'Block operation failed' }, requestId }, 500, { 'Cache-Control': 'no-store', 'X-Request-ID': requestId });
    }
  });

  app.use('/api/v1/reports', authMiddleware(middlewareOptions));
  app.post('/api/v1/reports', async (c) => {
    const { identity, claims } = getAuth(c);
    const requestId = crypto.randomUUID();
    const headers = { 'Cache-Control': 'no-store', 'X-Request-ID': requestId };
    const decision = authorize({ context: { identity, claims }, request: { minimumAuthLevel: 2 } });
    if (!decision.allowed) return c.json({ error: { code: 'forbidden', message: 'Report operation is not allowed' }, requestId }, 403, headers);
    if (!options.reportRepository || !options.reportQuota) return c.json({ error: { code: 'service_unavailable', message: 'Report service is not configured' }, requestId }, 503, headers);
    const quotaActor = verifiedQuotaActorFromIdentity(identity.userId);
    const requestGate = await options.reportQuota.recordRequest(quotaActor).catch(() => ({ result: 'unavailable' as const }));
    if (requestGate.result === 'unavailable') return c.json({ error: { code: 'service_unavailable', message: 'Report service is unavailable' }, requestId }, 503, headers);
    if (requestGate.result === 'rate_limited') return c.json({ error: { code: 'rate_limited', message: 'Too many requests' }, requestId }, 429, headers);
    const contentType = c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase();
    if (contentType !== 'application/json') return c.json({ error: { code: 'invalid_request', message: 'JSON Content-Type required' }, requestId }, 415, headers);
    const keyValidation = validateIdempotencyKey(c.req.header('idempotency-key'));
    if (!keyValidation.ok) return c.json({ error: { code: 'validation_failed', message: 'Idempotency-Key is invalid' }, requestId }, 422, headers);
    let parsedBody: ValidatedReportPayload;
    try {
      const raw = await readLimitedReportBody(c.req.raw);
      const parsed = parseAndValidateReportPayload(raw);
      if (!parsed.ok) return c.json({ error: { code: 'validation_failed', message: 'Report payload is invalid' }, requestId }, 422, headers);
      parsedBody = parsed.value;
    } catch (error) {
      return c.json({ error: { code: 'invalid_request', message: error instanceof ReportRequestTooLarge ? 'Report request too large' : 'Valid JSON body is required' }, requestId }, error instanceof ReportRequestTooLarge ? 413 : 400, headers);
    }
    const prepared = prepareReportPayloadForRepository(parsedBody);
    if (!prepared) return c.json({ error: { code: 'service_unavailable', message: 'Report service is unavailable' }, requestId }, 503, headers);
    const reservationId = createQuotaReservationId();
    const evidence = options.reportRepository.prepareReconciliationEvidence
      ? await options.reportRepository.prepareReconciliationEvidence(identity.userId, { ...prepared, idempotencyKey: keyValidation.normalized, requestId }).catch(() => null) as ReconciliationEvidence | null
      : null;
    if (!evidence) return c.json({ error: { code: 'service_unavailable', message: 'Report service is unavailable' }, requestId }, 503, headers);
    const reserved = await options.reportQuota.reserveAdmission(quotaActor, reservationId, evidence).catch(() => ({ result: 'unavailable' as const }));
    if (reserved.result === 'unavailable') return c.json({ error: { code: 'service_unavailable', message: 'Report service is unavailable' }, requestId }, 503, headers);
    if (reserved.result === 'rate_limited') return c.json({ error: { code: 'rate_limited', message: 'Too many requests' }, requestId }, 429, headers);
    if (reserved.result !== 'reserved' && reserved.result !== 'replayed') return c.json({ error: { code: 'conflict', message: 'Report request cannot be accepted' }, requestId }, 409, headers);
    const started = await options.reportQuota.beginSave(quotaActor, reservationId).catch(() => ({ result: 'unavailable' as const }));
    if (started.result !== 'started' && started.result !== 'replayed') {
      await options.reportQuota.finalize(quotaActor, reservationId, 'unknown_commit').catch(() => undefined);
      return c.json({ error: { code: 'service_unavailable', message: 'Report service is unavailable' }, requestId }, 503, headers);
    }
    let result;
    try {
      result = await options.reportRepository.createReport(
        { userId: identity.userId, authSubject: claims.sub, authLevel: identity.authLevel, accountStatus: identity.status },
        { ...prepared, idempotencyKey: keyValidation.normalized, requestId },
      );
    } catch {
      result = { result: 'unknown_commit' as const };
    }
    const quotaOutcome: ReportOutcome = result.result === 'unknown_commit' || result.result === 'unavailable' || result.result === 'db_unavailable' || result.result === 'connection_failure' || result.result === 'lock_timeout' || result.result === 'deadlock' || result.result === 'rollback'
      ? 'unknown_commit'
      : result.result;
    const finalized = await options.reportQuota.finalize(quotaActor, reservationId, quotaOutcome).catch(() => ({ result: 'unavailable' as const }));
    if (result.result === 'accepted' || result.result === 'replayed' || result.result === 'duplicate' || result.result === 'denied') {
      if (finalized.result === 'committed' || finalized.result === 'cancelled' || finalized.result === 'replayed') return c.json({ data: { accepted: true }, requestId }, 202, headers);
      return c.json({ error: { code: 'service_unavailable', message: 'Report service is unavailable' }, requestId }, 503, headers);
    }
    if (result.result === 'idempotency_conflict') return c.json({ error: { code: 'conflict', message: 'Report request conflicts with an existing request' }, requestId }, 409, headers);
    return c.json({ error: { code: 'service_unavailable', message: 'Report service is unavailable' }, requestId }, 503, headers);
  });

  app.use('/api/v1/staff/reports', authMiddleware(middlewareOptions));
  app.get('/api/v1/staff/reports', async (c) => {
    const { identity, claims } = getAuth(c);
    const requestId = crypto.randomUUID();
    const headers = { 'Cache-Control': 'no-store', 'X-Request-ID': requestId };
    const decision = authorize({ context: { identity, claims }, request: { minimumAuthLevel: 3, roles: ['admin'] } });
    if (!decision.allowed) return c.json({ error: { code: 'forbidden', message: 'Staff report access is not allowed' }, requestId }, 403, headers);
    if (!options.reportStaffReader) return c.json({ error: { code: 'service_unavailable', message: 'Staff report access is not configured' }, requestId }, 503, headers);
    try {
      const reports = await options.reportStaffReader.listAssigned(identity.userId, requestId);
      return c.json({ data: { reports }, requestId }, 200, headers);
    } catch {
      return c.json({ error: { code: 'internal_error', message: 'Staff report lookup failed' }, requestId }, 500, headers);
    }
  });

  const policy = options.accessPolicy ?? new AccessPolicyService();
  app.use('/api/v1/access', optionalAuthMiddleware(middlewareOptions));
  app.get('/api/v1/access', async (c) => {
    const operationParam = c.req.query('operation') ?? c.req.query('action');
    if (operationParam && !isAccessOperation(operationParam)) {
      return c.json({ error: { code: 'invalid_request', message: 'Unknown access operation' }, requestId: crypto.randomUUID() }, 400);
    }
    // HEISEI-WEB-003 Phase 2 audit: normalize the same way the block mutation routes
    // do (Issue #38 / SEC-002), for consistency and defense-in-depth. A full re-audit
    // found this route does NOT currently have an existence oracle of its own --
    // loadBlockRelation's underlying SQL (blockSql) is EXISTS(...)-based and returns
    // {false,false} identically for "real, unrelated target" and "nonexistent target"
    // (no FK-dependent row to leak), and no self-access comparison in
    // AccessPolicyService uses targetUserId today -- but an unnormalized, unvalidated
    // targetUserId reaching policy.decide()/loadBlockRelation/approveRelationship as a
    // raw string is still a latent inconsistency with every other route's input
    // handling, so it's normalized here rather than left as the one exception.
    // A present but unusable value is an error, never "no target": treating it as
    // absent would skip the block and relationship lookups below.
    const targetValues = c.req.queries('targetUserId') ?? [];
    const targetUserId = targetValues.length === 1 ? (normalizeUuid(targetValues[0]!) ?? undefined) : undefined;
    if (targetValues.length > 0 && !targetUserId) {
      const requestId = crypto.randomUUID();
      return c.json({ error: { code: 'invalid_request', message: 'Target user id is invalid' }, requestId }, 400, { 'Cache-Control': 'no-store', 'X-Request-ID': requestId });
    }
    const authContext = getOptionalAuth(c);
    let blockRelation: AccessPolicyInput['blockRelation'];
    if (targetUserId && authContext && options.loadBlockRelation) {
      try {
        blockRelation = await options.loadBlockRelation(authContext.identity.userId, targetUserId);
      } catch {
        blockRelation = null;
      }
    }
    const relationshipApproved = targetUserId && authContext && options.approveRelationship
      ? await options.approveRelationship(authContext.identity.userId, targetUserId).catch(() => false)
      : undefined;
    const prerequisitesApproved = operationParam && authContext && options.approvePrerequisites
      ? await options.approvePrerequisites(authContext.identity.userId, operationParam).catch(() => false)
      : undefined;
    const approvedScope = operationParam && authContext && options.approveScope
      ? await options.approveScope(authContext.identity.userId, operationParam).catch(() => false)
      : undefined;
    const input = { context: authContext, targetUserId, blockRelation, relationshipApproved, prerequisitesApproved, approvedScope };
    const data = operationParam
      ? { decision: policy.decide({ ...input, operation: operationParam }) }
      : { decisions: policy.decideAll(input) };
    const requestId = crypto.randomUUID();
    return c.json({ data, requestId }, 200, { 'Cache-Control': 'no-store', 'X-Request-ID': requestId });
  });

  return app;
}

/** Wires the provider-neutral JWT verifier to the RLS-scoped identity adapter. */
export function createApiAppWithDatabase(options: DatabaseApiOptions) {
  const identityLoader = new DatabaseIdentityLoader(new PostgresIdentityRecordStore(options.executor));
  const blockStore = new PostgresBlockRelationStore(options.executor);
  return createApiApp({
    auth: { verifier: options.verifier, identityLoader },
    loadBlockRelation: (actor, target) => blockStore.findBetween(actor, target),
    profileStore: new PostgresProfileStore(options.executor),
    blockStore: new PostgresBlockMutationStore(options.executor),
    reportRepository: options.reportRepository,
    reportQuota: options.reportQuota,
    reportStaffReader: options.reportStaffReader,
    allowedOrigins: options.allowedOrigins,
    accountRegistry: options.accountRegistry ?? new PostgresAccountRegistry(options.executor),
    providerRevocations: options.providerRevocations ?? new PostgresProviderRevocationStore(options.executor),
  });
}

class ProfileRequestTooLarge extends Error {}
class RequestTooLarge extends Error {}
class ReportRequestTooLarge extends Error {}

function prepareReportPayloadForRepository(payload: ValidatedReportPayload) {
  return prepareReportPayload({
    targetType: payload.targetType,
    targetUserId: payload.targetUserId,
    category: payload.category,
    categoryVersion: 'category-v1',
    normalizedDescription: payload.description ?? null,
    originalDescription: payload.rawDescription ?? null,
  });
}

async function readLimitedReportBody(request: Request): Promise<string> {
  const declared = request.headers.get('content-length');
  if (declared !== null && (!/^\d+$/u.test(declared) || Number(declared) > REPORT_MAX_BODY_BYTES)) throw new ReportRequestTooLarge();
  if (!request.body) throw new Error('Missing request body');
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > REPORT_MAX_BODY_BYTES) {
      await reader.cancel();
      throw new ReportRequestTooLarge();
    }
    parts.push(value);
  }
  const buffer = new Uint8Array(bytes);
  let offset = 0;
  for (const part of parts) { buffer.set(part, offset); offset += part.byteLength; }
  return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
}

async function readLimitedProfileJson(request: Request, maximumBytes: number): Promise<unknown> {
  const declared = request.headers.get('content-length');
  if (declared !== null && Number(declared) > maximumBytes) throw new ProfileRequestTooLarge();
  if (!request.body) throw new Error('Missing request body');
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maximumBytes) {
      await reader.cancel();
      throw new ProfileRequestTooLarge();
    }
    parts.push(value);
  }
  const buffer = new Uint8Array(bytes);
  let offset = 0;
  for (const part of parts) {
    buffer.set(part, offset);
    offset += part.byteLength;
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer)) as unknown;
}

async function readLimitedJson(request: Request, maximumBytes: number): Promise<unknown> {
  const declared = request.headers.get('content-length');
  if (declared !== null && Number(declared) > maximumBytes) throw new RequestTooLarge();
  if (!request.body) throw new Error('Missing request body');
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maximumBytes) {
      await reader.cancel();
      throw new RequestTooLarge();
    }
    parts.push(value);
  }
  const buffer = new Uint8Array(bytes);
  let offset = 0;
  for (const part of parts) {
    buffer.set(part, offset);
    offset += part.byteLength;
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer)) as unknown;
}

/** Exact https origins, or http on a loopback host. Anything else (including "*" and "null") is ignored. */
function isAllowableOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.origin !== value) return false;
    return url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
  } catch {
    return false;
  }
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value);
}

function normalizeUuid(value: string): string | null {
  return isUuid(value) ? value.toLowerCase() : null;
}

function isStrictBlockBody(value: unknown): value is { targetUserId: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return Object.keys(record).length === 1 && typeof record.targetUserId === 'string' && isUuid(record.targetUserId);
}

function safeProfile(profile: { userId: string; username: string; displayName: string; bio: string | null; favoriteGenres: string | null; avatarUrl: string | null; updatedAt: string }) {
  return {
    userId: profile.userId,
    username: profile.username,
    displayName: profile.displayName,
    bio: profile.bio,
    favoriteGenres: profile.favoriteGenres,
    avatarUrl: profile.avatarUrl,
    updatedAt: profile.updatedAt,
  };
}

const app = createApiApp();
export default app;
