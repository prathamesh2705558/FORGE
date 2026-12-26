const IDENTITY_URL = process.env.IDENTITY_URL || "http://localhost:3001";

// Asks Identity if a member exists and is active.
// Returns true, false, or null (Identity could not be reached).
async function memberIsActive(memberId, token) {
  try {
    const r = await fetch(`${IDENTITY_URL}/members/${encodeURIComponent(memberId)}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(3000), // do not wait more than 3 seconds
    });
    if (r.status === 404) return false;
    if (!r.ok) return null;
    const data = await r.json();
    return data.isActive === true;
  } catch (err) {
    return null;
  }
}

module.exports = { memberIsActive };