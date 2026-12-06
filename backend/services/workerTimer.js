// One pass at a time; shutdown drains the current pass rather than interrupting it.
function startWorkerTimer(task, intervalMs, onError) {
  let pending = null;
  const timer = setInterval(() => {
    if (pending) return;
    pending = Promise.resolve().then(task).catch(onError).finally(() => { pending = null; });
  }, intervalMs);
  timer.unref();
  return async function stop() {
    clearInterval(timer);
    await pending;
  };
}
module.exports = startWorkerTimer;
