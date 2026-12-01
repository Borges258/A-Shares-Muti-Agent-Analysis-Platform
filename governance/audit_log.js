import { randomUUID } from "node:crypto";

class AuditLogError extends Error {
  constructor(message) {
    super(message);
    this.name = "AuditLogError";
  }
}

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  for (const child of Object.values(value)) {
    deepFreeze(child);
  }
  return value;
}

class AuditLog {
  #events = [];
  #clock;

  constructor(clock = () => new Date(), { store = null } = {}) {
    this.#clock = clock;
    this.store = store;
    if (store) {
      const saved = store.read();
      if (!Array.isArray(saved)) throw new AuditLogError("Persisted audit log must be an array");
      this.#events = saved.map((event) => deepFreeze(event));
    }
  }

  append({ eventType, actorRole, entityType, entityId, payload = {} }) {
    for (const [field, value] of Object.entries({ eventType, actorRole, entityType, entityId })) {
      if (typeof value !== "string" || value.trim().length === 0) {
        throw new AuditLogError(`${field} is required`);
      }
    }
    const event = deepFreeze({
      eventId: randomUUID(),
      eventType,
      actorRole,
      entityType,
      entityId,
      timestamp: this.#clock().toISOString(),
      payload: structuredClone(payload)
    });
    this.#events.push(event);
    try {
      this.store?.write(this.#events);
    } catch (error) {
      this.#events.pop();
      throw new AuditLogError(`Audit event was not persisted: ${error.message}`);
    }
    return event;
  }

  query({ entityType, entityId, eventType } = {}) {
    return this.#events
      .filter((event) => (!entityType || event.entityType === entityType)
        && (!entityId || event.entityId === entityId)
        && (!eventType || event.eventType === eventType))
      .map((event) => structuredClone(event));
  }

  size() {
    return this.#events.length;
  }
}

export { AuditLog, AuditLogError };
