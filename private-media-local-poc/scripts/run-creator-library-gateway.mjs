import { createCreatorLibraryProductionServer } from "../src/creator-library-production-server.js";

let app;
let stopping = false;

async function stop(signal) {
  if (stopping) return;
  stopping = true;
  try {
    if (app) await app.close();
    process.stdout.write("Creator Library gateway stopped (" + signal + ").\n");
  } catch {
    process.stderr.write("Creator Library gateway shutdown failed.\n");
    process.exitCode = 1;
  }
}

process.once("SIGINT", () => { void stop("SIGINT"); });
process.once("SIGTERM", () => { void stop("SIGTERM"); });

try {
  app = createCreatorLibraryProductionServer();
  const address = await app.listen();
  const rendered = typeof address === "object" && address
    ? (address.address.includes(":") ? "[" + address.address + "]" : address.address) + ":" + address.port
    : String(address);
  process.stdout.write("Creator Library gateway listening on " + rendered + ".\n");
} catch {
  process.stderr.write("Creator Library gateway could not start. Check required environment and dedicated database-role provisioning.\n");
  if (app) await app.close().catch(() => {});
  process.exitCode = 1;
}
