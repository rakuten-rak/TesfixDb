// The Web Worker. tesfix.mjs starts it; applications never import this file.
import { TesfixCore } from "./core.mjs";
import { createHost, serve } from "./host.mjs";

serve(createHost(TesfixCore), {
  post: (message) => self.postMessage(message),
  onMessage: (callback) => {
    self.onmessage = (event) => callback(event.data);
  },
});
