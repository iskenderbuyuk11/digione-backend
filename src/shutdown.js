// SSE responses keep HTTP close pending indefinitely unless explicitly ended.
export async function closeServer(server, closeRealtime, { graceMs = 1500 } = {}) {
  const closed = new Promise(resolve => server.close(resolve));
  server.closeIdleConnections?.();
  const force = setTimeout(() => server.closeAllConnections?.(), graceMs);
  force.unref();
  try {
    await Promise.all([closed, closeRealtime()]);
  } finally {
    clearTimeout(force);
  }
}
