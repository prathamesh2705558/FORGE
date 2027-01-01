// What we pass on to the services: the token and the correlation id
function serviceHeaders(req) {
  const h = { "x-correlation-id": req.correlationId };
  if (req.headers.authorization) h.authorization = req.headers.authorization;
  return h;
}

// Makes a route that forwards the whole request to one service and returns its answer.
// /api/projects/CHK/tasks?x=1  ->  <service>/projects/CHK/tasks?x=1
function forward(baseUrl, serviceName) {
  return async (req, res) => {
    const upstreamPath = req.originalUrl.replace(/^\/api/, "");
    const headers = serviceHeaders(req);

    let body;
    if (!["GET", "HEAD"].includes(req.method) && req.body && Object.keys(req.body).length > 0) {
      body = JSON.stringify(req.body);
      headers["content-type"] = "application/json";
    }

    let upstream;
    try {
      upstream = await fetch(baseUrl + upstreamPath, {
        method: req.method,
        headers,
        body,
        signal: AbortSignal.timeout(10000), // do not wait more than 10 seconds
      });
    } catch (err) {
      const timedOut = err.name === "TimeoutError";
      return res.status(timedOut ? 504 : 503).json({
        error: `${serviceName} service ${timedOut ? "timed out" : "is unavailable"}`,
        correlationId: req.correlationId,
      });
    }

    const text = await upstream.text();
    const type = upstream.headers.get("content-type");
    if (type) res.setHeader("content-type", type);
    res.status(upstream.status).send(text);
  };
}

// A simple GET that returns JSON, or throws if the service fails
async function getJson(url, req) {
  const r = await fetch(url, {
    headers: serviceHeaders(req),
    signal: AbortSignal.timeout(5000),
  });
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  return r.json();
}

module.exports = { forward, getJson, serviceHeaders };