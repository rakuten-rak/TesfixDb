// Tesfix for the browser: an embedded JSON document database.
//
//   const db = await Tesfix.open('myapp');                 // saved in IndexedDB
//   await db.insert('users', '1', { name: 'Ama', age: 28 });
//   await db.find('users', { where: [['age', '>', 25]], order_by: [['age', 'desc']], limit: 10 });
//
// Every call returns a Promise. The database itself runs in a Web Worker, so even a slow query
// never freezes the page. Calls made on one database run in the order you made them.
//
// This file runs on the page. The worker (worker.mjs) runs the WebAssembly engine (core.mjs).
import { TesfixError, checkDatabaseName, toJson } from "./errors.mjs";

export { TesfixError };

const DEFAULT_TRANSACTION_TIMEOUT_MS = 30000;

// ---------------------------------------------------------------------------
// The conversation with the worker: numbered requests, answers matched by number.
// ---------------------------------------------------------------------------
let runtime = null; // one worker per page, shared by every database

class Runtime {
  constructor(worker) {
    this.worker = worker;
    this.pending = new Map();
    this.nextId = 1;
    this.dead = false;
    worker.addEventListener("message", (event) => this._onMessage(event.data));
    worker.addEventListener("error", (event) =>
      this._fail(
        `The Tesfix worker failed: ${
          (event && event.message) || "unknown error"
        }`
      )
    );
    worker.addEventListener("messageerror", () =>
      this._fail("The Tesfix worker sent a message that could not be read")
    );
  }

  request(op, db, args) {
    if (this.dead) {
      return Promise.reject(
        new TesfixError(
          "The Tesfix worker is not running (was Tesfix.shutdown() called?)",
          "NOT_OPEN"
        )
      );
    }
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      try {
        this.worker.postMessage({ id, op, db, args });
      } catch (e) {
        this.pending.delete(id);
        reject(
          new TesfixError(
            `Could not send to the Tesfix worker: ${e.message}`,
            "ERROR"
          )
        );
      }
    });
  }

  _onMessage(message) {
    const entry = this.pending.get(message.id);
    if (!entry) return;
    this.pending.delete(message.id);
    if (message.ok) entry.resolve(message.result);
    else
      entry.reject(new TesfixError(message.error.message, message.error.code));
  }

  // The worker crashed: reject everything waiting, and let the next open() start a fresh one.
  _fail(message) {
    this._stop(new TesfixError(message, "ERROR"));
  }

  _stop(error) {
    this.dead = true;
    if (runtime === this) runtime = null;
    for (const entry of this.pending.values()) entry.reject(error);
    this.pending.clear();
    try {
      this.worker.terminate();
    } catch (e) {
      // already gone
    }
  }
}

function createWorker(options) {
  if (options.worker)
    return typeof options.worker === "function"
      ? options.worker()
      : options.worker;
  if (typeof Worker === "undefined") {
    throw new TesfixError(
      "Web Workers are not available here. Use Tesfix in a browser, or pass options.worker.",
      "UNAVAILABLE"
    );
  }
  // Bundlers (Vite, webpack 5) recognise exactly this pattern and include worker.mjs.
  return new Worker(new URL("./worker.mjs", import.meta.url), {
    type: "module",
    name: "tesfix",
  });
}

function getRuntime(options) {
  if (!runtime || runtime.dead) runtime = new Runtime(createWorker(options));
  return runtime;
}

// The worker resolves a relative address against its own location, so make it absolute here.
function absoluteUrl(url) {
  try {
    return new URL(url, globalThis.location && globalThis.location.href).href;
  } catch (e) {
    return url;
  }
}

function withTimeout(promise, ms) {
  if (!ms || ms <= 0) return Promise.resolve(promise);
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new TesfixError(
            `The transaction did not finish within ${ms} ms and was rolled back. ` +
              'Inside the callback use the "tx" object, not "db": a call on "db" waits for the transaction to end.',
            "TRANSACTION_TIMEOUT"
          )
        ),
      ms
    );
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() =>
    clearTimeout(timer)
  );
}

// ---------------------------------------------------------------------------
// The operations shared by a database and by a transaction.
// They differ only in how a request is sent (_dispatch).
// ---------------------------------------------------------------------------
class Operations {
  async insert(collection, id, doc) {
    await this._dispatch("insert", [
      collection,
      String(id),
      toJson(doc, "Document"),
    ]);
  }

  // the document, or null if the id does not exist
  async get(collection, id) {
    const text = await this._dispatch("get", [collection, String(id)]);
    return text === null ? null : JSON.parse(text);
  }

  // merge changes into a document; null removes a key. false if the id does not exist
  async patch(collection, id, changes) {
    return this._dispatch("patch", [
      collection,
      String(id),
      toJson(changes, "Patch"),
    ]);
  }

  // false if the id does not exist
  async delete(collection, id) {
    return this._dispatch("delete", [collection, String(id)]);
  }

  // query: { where: [[field, op, value], ...], order_by: [[field, 'desc'], ...], limit, offset }
  // omit it to get the whole collection. Returns an array of documents.
  async find(collection, query = null) {
    const text = await this._dispatch("find", [
      collection,
      query === null ? null : toJson(query, "Query"),
    ]);
    return JSON.parse(text);
  }

  // number of matching documents (limit and offset are ignored)
  async count(collection, query = null) {
    return this._dispatch("count", [
      collection,
      query === null ? null : toJson(query, "Query"),
    ]);
  }

  async createIndex(collection, field) {
    await this._dispatch("createIndex", [collection, field]);
  }
}

// What a transaction callback receives. Its calls belong to the transaction.
class Transaction extends Operations {
  constructor(database) {
    super();
    this._database = database;
    this._active = true;
  }

  _dispatch(op, args) {
    if (!this._active) {
      return Promise.reject(
        new TesfixError(
          "This transaction has already finished",
          "INVALID_ARGUMENT"
        )
      );
    }
    return this._database._rt.request(op, this._database._id, args);
  }
}

export class Tesfix extends Operations {
  // Use `await Tesfix.open()`, not `new Tesfix()`.
  constructor(rt, id, persistent) {
    super();
    this._rt = rt;
    this._id = id;
    this.persistent = persistent;
    this._closed = false;
    this._txTail = Promise.resolve(); // settles when the last queued transaction has finished
    this._pendingTx = 0;
  }

  // open()            -> temporary database in memory
  // open('myapp')     -> saved in the browser's IndexedDB under that name
  // options.wasmUrl   -> where tesfix_wasm.wasm is served from (only the first open() uses it)
  // options.worker    -> a Worker, or a function returning one, if your bundler needs to make it
  static async open(name = null, options = {}) {
    checkDatabaseName(name);
    const rt = getRuntime(options);
    const wasmUrl = options.wasmUrl ? absoluteUrl(options.wasmUrl) : undefined;
    const id = await rt.request("open", null, { name, wasmUrl });
    return new Tesfix(rt, id, name !== null);
  }

  // Save and close every database and stop the worker (for tests and hot reloading).
  static async shutdown() {
    const rt = runtime;
    if (!rt) return;
    runtime = null;
    try {
      if (!rt.dead) await rt.request("closeAll", null, null);
    } finally {
      rt._stop(new TesfixError("The Tesfix worker was shut down", "NOT_OPEN"));
    }
  }

  // Runs fn(tx) as one all-or-nothing unit: commits when fn finishes, rolls back when it throws.
  //
  // Inside fn use `tx`, not `db`. While a transaction runs, calls made on `db` from elsewhere
  // wait until it ends, so nothing slips into it. If fn itself waits on a `db` call it would
  // wait forever, so a transaction that runs longer than options.timeoutMs (default 30 seconds,
  // 0 turns it off) is rolled back and rejected with the code TRANSACTION_TIMEOUT.
  async transaction(fn, options = {}) {
    if (this._closed) throw new TesfixError("Database is closed", "NOT_OPEN");
    if (typeof fn !== "function")
      throw new TesfixError(
        "transaction() needs a function",
        "INVALID_ARGUMENT"
      );
    const timeoutMs =
      options.timeoutMs === undefined
        ? DEFAULT_TRANSACTION_TIMEOUT_MS
        : options.timeoutMs;

    // Take a place in the queue: earlier transactions go first.
    const previous = this._txTail;
    let finished;
    this._txTail = new Promise((resolve) => {
      finished = resolve;
    });
    this._pendingTx++;

    const tx = new Transaction(this);
    try {
      await previous;
      await this._rt.request("begin", this._id, []);

      let result;
      try {
        result = await withTimeout(fn(tx), timeoutMs);
      } catch (error) {
        await this._rt.request("rollback", this._id, []).catch(() => {});
        throw error;
      }

      try {
        await this._rt.request("commit", this._id, []);
      } catch (error) {
        await this._rt.request("rollback", this._id, []).catch(() => {});
        throw error;
      }
      return result;
    } finally {
      tx._active = false;
      this._pendingTx--;
      finished();
    }
  }

  // Wait until everything written so far is saved in IndexedDB.
  // (Writes are also saved automatically about 300 ms after the last one.)
  async flush() {
    await this._dispatch("flush", []);
  }

  // Save and close. Calls made before close() finish first; calls made after it are rejected.
  async close() {
    if (this._closed) return;
    const waitFor = this._pendingTx > 0 ? this._txTail : null;
    this._closed = true;
    if (waitFor) await waitFor;
    await this._rt.request("close", this._id, []);
  }

  // Sends a request. Called in order, requests are sent in order. While a transaction is queued or
  // running, a request waits for the transactions that were queued BEFORE it was made.
  _dispatch(op, args) {
    if (this._closed)
      return Promise.reject(new TesfixError("Database is closed", "NOT_OPEN"));
    if (this._pendingTx > 0) {
      return this._txTail.then(() => this._rt.request(op, this._id, args));
    }
    return this._rt.request(op, this._id, args);
  }
}
