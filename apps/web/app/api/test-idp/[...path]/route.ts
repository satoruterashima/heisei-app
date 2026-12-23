import { NextResponse, type NextRequest } from 'next/server';

// Local test endpoints (a mock of Firebase's REST API and an outbox). They exist only outside
// production builds and only with HEISEI_TEST_AUTH=1; everywhere else this route answers 404.
const notFound = () => new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  // Written inline so that the bundler removes everything below from production output.
  if (process.env.NODE_ENV === 'production' || process.env.HEISEI_TEST_AUTH !== '1') return notFound();
  const { path } = await context.params;
  const method = path.at(-1)?.split(':')[1];
  if (path.length !== 2 || path[0] !== 'v1' || !path[1]?.startsWith('accounts:') || !method) return notFound();
  const { devMockIdp } = await import('@/lib/auth/testing/dev-runtime');
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const result = await (await devMockIdp()).handle(method, body);
  return json(result.body, result.status);
}

export async function GET(_request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  // Written inline so that the bundler removes everything below from production output.
  if (process.env.NODE_ENV === 'production' || process.env.HEISEI_TEST_AUTH !== '1') return notFound();
  const { path } = await context.params;
  if (path.length !== 1 || path[0] !== 'outbox') return notFound();
  const { devMockIdp } = await import('@/lib/auth/testing/dev-runtime');
  return json({ data: { outbox: (await devMockIdp()).outbox } });
}
