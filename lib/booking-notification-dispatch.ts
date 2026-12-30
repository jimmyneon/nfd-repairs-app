// Register background work with the hosting runtime, not a detached browser fetch.
// If the runtime cannot register the task, await it instead of dropping it.
export async function dispatchBookingNotification(
  send: () => Promise<void>,
  defer: boolean,
  register: (task: Promise<void>) => void,
): Promise<void> {
  const task = send().catch(error => { console.error('Booking notification failed:', error) })
  if (defer) {
    try {
      register(task)
      return
    } catch {
      // Unsupported runtime: preserve the original synchronous send behaviour.
    }
  }
  await task
}
