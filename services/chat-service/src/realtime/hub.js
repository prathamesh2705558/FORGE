let io = null;

function setIo(instance) {
  io = instance;
}

function room(channelId) {
  return `channel:${channelId}`;
}

// Every socket also sits in a personal room, so we can reach one person on all their tabs
function userRoom(memberId) {
  return `user:${memberId}`;
}

function emitToChannel(channelId, event, payload) {
  if (io) io.to(room(channelId)).emit(event, payload);
}

function emitToUser(memberId, event, payload) {
  if (io) io.to(userRoom(memberId)).emit(event, payload);
}

module.exports = { setIo, room, userRoom, emitToChannel, emitToUser };