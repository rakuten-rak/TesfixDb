// The worker's side of the conversation. It receives requests, runs them on the synchronous
// engine, and sends back answers. It knows nothing about browsers or Node: the glue files
// (worker.mjs for browsers, worker-node.mjs for Node) connect it to a real message channel.
//
// A request:  { id, op, db, args }
// An answer:  { id, ok: true, result }   or   { id, ok: false, error: { message, code } }
import { TesfixError } from "./errors.mjs";

// `Core` is the engine class (TesfixCore). Tests pass a mock with the same shape.
export function createHost(Core) {
  const databases = new Map(); // database number -> open engine
  let nextNumber = 1;

  function lookup(number) {
    const database = databases.get(number);
    if (!database) throw new TesfixError("Database is closed", "NOT_OPEN");
    return database;
  }

  return async function handle(request) {
    const { op, db, args } = request;

    if (op === "open") {
      const database = await Core.open(args.name, { wasmUrl: args.wasmUrl });
      const number = nextNumber++;
      databases.set(number, database);
      return number;
    }

    if (op === "closeAll") {
      for (const database of databases.values()) await database.close();
      databases.clear();
      return null;
    }

    const database = lookup(db);
    switch (op) {
      case "insert":
        database.insertJson(args[0], args[1], args[2]);
        return null;
      case "get":
        return database.getJson(args[0], args[1]);
      case "patch":
        return database.patchJson(args[0], args[1], args[2]);
      case "delete":
        return database.delete(args[0], args[1]);
      case "find":
        return database.findJson(args[0], args[1]);
      case "count":
        return database.countJson(args[0], args[1]);
      case "createIndex":
        database.createIndex(args[0], args[1]);
        return null;
      case "begin":
        database.begin();
        return null;
      case "commit":
        database.commit();
        return null;
      case "rollback":
        database.rollback();
        return null;
      case "flush":
        await database.flush();
        return null;
      case "close":
        databases.delete(db);
        await database.close();
        return null;
      default:
        throw new TesfixError(`Unknown operation: ${op}`, "ERROR");
    }
  };
}

// Connects a handler to a message channel: { post(message), onMessage(callback) }.
// Quick operations finish before the next message is read, so requests run in the order sent.
export function serve(handle, channel) {
  channel.onMessage(async (request) => {
    try {
      const result = await handle(request);
      channel.post({ id: request.id, ok: true, result });
    } catch (e) {
      channel.post({
        id: request.id,
        ok: false,
        error: {
          message: String((e && e.message) || e),
          code: (e && e.code) || "ERROR",
        },
      });
    }
  });
}
