#!/usr/bin/env node
import "dotenv/config";
import pg from "pg";
import { MongoClient } from "mongodb";
import { createCommunityServer } from "./auth/app.js";
import { readAuthConfig } from "./auth/config.js";
import { PostgresAuthStore } from "./auth/store.js";
import { readInteractionConfig } from "./interactions/config.js";
import { MongoInteractionStore } from "./interactions/store.js";
import { InteractionEventBroker } from "./realtime/events.js";
import { attachInteractionWebSocket } from "./realtime/hub.js";
import { PostgresAdminStore } from "./admin/store.js";

const { Pool } = pg;

async function main(): Promise<void> {
  const config = readAuthConfig();
  const interactionConfig = readInteractionConfig();
  const pool = new Pool({ connectionString: config.databaseUrl });
  const store = new PostgresAuthStore(pool);
  const admin = new PostgresAdminStore(pool);
  const mongo = new MongoClient(interactionConfig.mongoUri);
  await mongo.connect();
  const interactions = new MongoInteractionStore(
    mongo.db(interactionConfig.mongoDb).collection("interacciones"),
  );
  await interactions.ensureIndexes();
  const realtime = new InteractionEventBroker((error) => {
    console.error("No se pudo publicar un evento en tiempo real", error);
  });
  const server = createCommunityServer({
    store,
    interactions,
    admin,
    realtime,
    sessionTtlHours: config.sessionTtlHours,
    secureCookie: config.secureCookie,
  });
  const realtimeHub = attachInteractionWebSocket(server, store, realtime);

  const shutdown = (): void => {
    void realtimeHub.close().finally(() => {
      server.close(() => {
        void Promise.allSettled([store.close(), mongo.close()]).finally(() => process.exit(0));
      });
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  server.listen(config.port, "0.0.0.0", () => {
    console.log(`COMMUNITY 360 disponible en http://localhost:${config.port}`);
  });
}

main().catch((error: unknown) => {
  console.error(
    `No se pudo iniciar COMMUNITY 360: ${error instanceof Error ? error.message : "error desconocido"}`,
  );
  process.exitCode = 1;
});
