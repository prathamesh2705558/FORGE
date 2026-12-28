// Adds one row to a task's timeline.
// `db` is either `prisma` or a transaction (`tx`), so it can join a bigger operation.
function logActivity(db, { task, key, actorId, type, data = {}, internal = false, linkSuffix = "" }) {
  return db.activity.create({
    data: {
      taskId: task.id,
      actorId,
      type,
      data: JSON.parse(JSON.stringify(data)), // makes dates and such safe to store
      internal,
      link: `/tasks/${key}-${task.number}${linkSuffix}`,
    },
  });
}

module.exports = { logActivity };