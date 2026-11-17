export async function cms(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.method && init.method !== 'GET') {
    const token = await fetch('/api/csrf', { cache: 'no-store' }).then(async response => {
      if (!response.ok) throw new Error('CSRF unavailable');
      return (await response.json() as { token: string }).token;
    });
    headers.set('x-cms-csrf', token);
    headers.set('content-type', 'application/json');
  }
  return fetch(`/api/cms/${path}`, { ...init, headers, credentials: 'same-origin', cache: 'no-store' });
}
