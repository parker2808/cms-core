// S6 P9: Next's after(), loaded lazily. The route files that call it are imported by the test suite under plain Node,
// where `next/server` cannot be resolved as a value import. A dynamic import keeps that module out of the route's
// static graph: inside a Next request it resolves and after() registers the task; anywhere else (tests, scripts) the
// import or after() fails and nothing is scheduled. The rows then wait for the next trigger.

export async function afterResponse(task: () => Promise<void>): Promise<void> {
  try {
    const { after } = await import('next/server');
    after(task);
  } catch {
    // No Next request scope: the drain is not scheduled here.
  }
}
