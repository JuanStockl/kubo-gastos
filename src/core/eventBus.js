/* Kubo EventBus — lightweight pub/sub for decoupled modules */

/**
 * Create a new isolated EventBus instance.
 */
export function createEventBus() {
  const listeners = new Map();

  function on(event, handler) {
    if (typeof handler !== 'function') return () => {};
    let set = listeners.get(event);
    if (!set) {
      set = new Set();
      listeners.set(event, set);
    }
    set.add(handler);
    return () => off(event, handler);
  }

  function off(event, handler) {
    const set = listeners.get(event);
    if (!set) return;
    set.delete(handler);
    if (set.size === 0) listeners.delete(event);
  }

  function emit(event, payload) {
    const set = listeners.get(event);
    if (!set) return;
    for (const handler of Array.from(set)) {
      try {
        handler(payload);
      } catch (err) {
        console.error(`[eventBus] Error in listener for "${event}":`, err);
      }
    }
  }

  return { on, off, emit };
}

export const eventBus = createEventBus();
