let io = null;

function setIo(instance) {
  io = instance;
}

function room(channelId) {
  return `channel:${channelId}`;
}

function emitToChannel(channelId, event, payload) {
  if (io) io.to(room(channelId)).emit(event, payload);
}

module.exports = { setIo, room, emitToChannel };