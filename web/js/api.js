// Server API client: configuration, run tokens and the top 10.
// The score POST to /api/scores is also what the arcade launcher's bridge
// watches to know that a game has ended.

async function req(method, path, body) {
  const r = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
    cache: 'no-store',
  });
  let data = null;
  try { data = await r.json(); } catch { /* empty */ }
  if (!r.ok) {
    const e = new Error((data && data.error) || `HTTP ${r.status}`);
    e.status = r.status;
    throw e;
  }
  return data;
}

export const api = {
  config: () => req('GET', '/api/config'),
  run: (difficulty, level = 1) => req('POST', '/api/run', { difficulty, level }),
  scores: (difficulty = 'all') => req('GET', '/api/scores?difficulty=' + encodeURIComponent(difficulty)),
  submit: (entry) => req('POST', '/api/scores', entry),
};
