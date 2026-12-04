/** Any value that can be stored in a document. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/** A plain JSON object. Documents must be objects (not arrays or single values). */
export type Document = { [key: string]: JsonValue };

/** Comparison operators allowed in a condition. */
export type Operator = "=" | "!=" | "<" | "<=" | ">" | ">=";

/**
 * [field, operator, value]. The field may be nested with dots: "address.city".
 * The value must be a string, number or boolean.
 */
export type Condition = [
  field: string,
  operator: Operator,
  value: string | number | boolean
];

/** [field] or [field, "asc" | "desc"]. The default direction is "asc". */
export type SortKey =
  | [field: string]
  | [field: string, direction: "asc" | "desc"];

export interface Query {
  /** Every condition must match (AND). */
  where?: Condition[];
  /** Sort keys; later keys break ties. Documents with equal keys are ordered by id. */
  order_by?: SortKey[];
  /** Maximum number of documents to return. */
  limit?: number;
  /** Number of matching documents to skip (for paging). */
  offset?: number;
}

export type TesfixErrorCode =
  | "ERROR"
  | "NOT_OPEN"
  | "INVALID_ARGUMENT"
  | "INVALID_JSON"
  | "INVALID_QUERY"
  | "SQL_ERROR"
  | "OPEN_FAILED"
  | "UNAVAILABLE"
  | "TRANSACTION_TIMEOUT";

/** Every failure is a `TesfixError`. */
export class TesfixError extends Error {
  name: "TesfixError";
  code: TesfixErrorCode;
  constructor(message: string, code?: TesfixErrorCode);
}

/** What Tesfix needs from a Web Worker. A browser `Worker` fits. */
export interface WorkerLike {
  postMessage(message: unknown): void;
  addEventListener(
    type: "message" | "error" | "messageerror",
    listener: (event: any) => void
  ): void;
  terminate(): unknown;
}

export interface OpenOptions {
  /**
   * URL of tesfix_wasm.wasm, for apps where it is served from a different place than the
   * JavaScript (a CDN, a /public folder, a bundler asset URL).
   * Only the first open() call in a page uses it.
   */
  wasmUrl?: string;
  /**
   * A Worker (or a function that returns one) running Tesfix's worker script, for bundlers that
   * cannot create it automatically. Only the first open() call in a page uses it.
   */
  worker?: WorkerLike | (() => WorkerLike);
}

export interface TransactionOptions {
  /**
   * Roll back and reject with `TRANSACTION_TIMEOUT` if the callback takes longer than this many
   * milliseconds. Default 30000. Use 0 to turn the limit off.
   */
  timeoutMs?: number;
}

/** The calls a database and a transaction have in common. */
export interface Operations {
  /** Create a document, or replace the one with the same id. */
  insert<T extends object = Document>(
    collection: string,
    id: string | number,
    doc: T
  ): Promise<void>;

  /** The document, or `null` if the id does not exist. */
  get<T extends object = Document>(
    collection: string,
    id: string | number
  ): Promise<T | null>;

  /**
   * Merge `changes` into an existing document (JSON Merge Patch, RFC 7396):
   * nested objects merge, arrays are replaced whole, and `null` removes a key.
   * Resolves to `false` if the id does not exist.
   */
  patch(
    collection: string,
    id: string | number,
    changes: { [key: string]: JsonValue }
  ): Promise<boolean>;

  /** Resolves to `false` if the id does not exist. */
  delete(collection: string, id: string | number): Promise<boolean>;

  /** Matching documents; the whole collection when `query` is omitted. */
  find<T extends object = Document>(
    collection: string,
    query?: Query | null
  ): Promise<T[]>;

  /** Number of matching documents. `order_by`, `limit` and `offset` are ignored. */
  count(collection: string, query?: Query | null): Promise<number>;

  /** Speed up queries on a field (nested fields use dots, e.g. "address.city"). */
  createIndex(collection: string, field: string): Promise<void>;
}

/** What a transaction callback receives. Its calls belong to the transaction. */
export interface Transaction extends Operations {}

/**
 * Every call returns a Promise. The database runs in a Web Worker, so a slow query never
 * freezes the page. Calls made on one database run in the order you made them.
 */
export class Tesfix implements Operations {
  /**
   * Open a database.
   * - `Tesfix.open()` gives a temporary database in memory.
   * - `Tesfix.open('myapp')` saves to the browser's IndexedDB under that name
   *   (letters, digits, `_`, `.` and `-`; it cannot start with `.` or `-`).
   */
  static open(name?: string | null, options?: OpenOptions): Promise<Tesfix>;

  /** Save and close every database, and stop the worker. For tests and hot reloading. */
  static shutdown(): Promise<void>;

  insert<T extends object = Document>(
    collection: string,
    id: string | number,
    doc: T
  ): Promise<void>;
  get<T extends object = Document>(
    collection: string,
    id: string | number
  ): Promise<T | null>;
  patch(
    collection: string,
    id: string | number,
    changes: { [key: string]: JsonValue }
  ): Promise<boolean>;
  delete(collection: string, id: string | number): Promise<boolean>;
  find<T extends object = Document>(
    collection: string,
    query?: Query | null
  ): Promise<T[]>;
  count(collection: string, query?: Query | null): Promise<number>;
  createIndex(collection: string, field: string): Promise<void>;

  transaction<R>(
    fn: (tx: Transaction) => R | Promise<R>,
    options?: TransactionOptions
  ): Promise<R>;

  /**
   * Wait until everything written so far is saved in IndexedDB.
   * Writes are also saved automatically about 300 ms after the last one.
   */
  flush(): Promise<void>;

  /** Save and close. Calls made before `close()` finish first; calls made after it are rejected. */
  close(): Promise<void>;
}
