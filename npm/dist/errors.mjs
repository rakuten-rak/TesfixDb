// Shared by the page (main thread) and the worker.

// Status numbers returned by the C API. They are a stable contract (see tesfix_c.h).
export const STATUS_NAMES = Object.freeze({
  1: "ERROR",
  2: "NOT_FOUND",
  3: "NOT_OPEN",
  4: "INVALID_ARGUMENT",
  5: "INVALID_JSON",
  6: "INVALID_QUERY",
  7: "SQL_ERROR",
  8: "OPEN_FAILED",
});

// Every failure is a TesfixError. Branch on `code`, not on the message text.
// Besides the names above, JavaScript adds UNAVAILABLE and TRANSACTION_TIMEOUT.
export class TesfixError extends Error {
  constructor(message, code = "ERROR") {
    super(message);
    this.name = "TesfixError";
    this.code = code;
  }
}

// JSON text for a value, or a TesfixError (INVALID_JSON) instead of a raw TypeError.
// Catches BigInt, circular objects and values like undefined or functions.
export function toJson(value, what = "Value") {
  let text;
  try {
    text = JSON.stringify(value);
  } catch (e) {
    throw new TesfixError(
      `${what} cannot be converted to JSON: ${e.message}`,
      "INVALID_JSON"
    );
  }
  if (text === undefined) {
    throw new TesfixError(
      `${what} cannot be converted to JSON`,
      "INVALID_JSON"
    );
  }
  return text;
}

const NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

export function checkDatabaseName(name) {
  if (name !== null && !NAME_PATTERN.test(name)) {
    throw new TesfixError(
      "Database name may only use letters, digits, _ . - and cannot start with . or -",
      "INVALID_ARGUMENT"
    );
  }
}
