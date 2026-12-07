import { parseStored, defaultState } from "./logic.js";

function fail(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

export function createStore(storage, key = "daily-reflect-state") {
  let protectExisting = false;

  return {
    load() {
      try {
        const text = storage.getItem(key);
        const parsed = parseStored(text);
        if (!parsed.ok) {
          protectExisting = true;
          return { state: defaultState(), unreadable: true, storageBlocked: false };
        }
        protectExisting = false;
        return { state: parsed.state, unreadable: false, storageBlocked: false };
      } catch {
        return { state: defaultState(), unreadable: false, storageBlocked: true };
      }
    },
    save(state, { force = false } = {}) {
      if (protectExisting && !force) throw fail("protected");
      try {
        storage.setItem(key, JSON.stringify(state));
        protectExisting = false;
      } catch {
        throw fail("quota");
      }
    },
    clear() {
      storage.removeItem(key);
      protectExisting = false;
    },
  };
}
