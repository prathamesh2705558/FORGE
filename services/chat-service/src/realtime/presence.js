// memberId -> how many sockets (tabs/devices) are open right now
const online = new Map();

// Returns true if this member just came online (their first socket)
function connected(memberId) {
  const n = (online.get(memberId) || 0) + 1;
  online.set(memberId, n);
  return n === 1;
}

// Returns true if this member just went offline (their last socket closed)
function disconnected(memberId) {
  const n = (online.get(memberId) || 0) - 1;
  if (n <= 0) {
    online.delete(memberId);
    return true;
  }
  online.set(memberId, n);
  return false;
}

function onlineAmong(ids) {
  return ids.filter((id) => online.has(id));
}

function allOnline() {
  return [...online.keys()];
}

module.exports = { connected, disconnected, onlineAmong, allOnline };