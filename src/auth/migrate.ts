#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import path from "node:path";
import "dotenv/config";
import pg from "pg";

const { Pool } = pg;

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error("Falta la variable de entorno DATABASE_URL");
  const sqlPath = path.resolve("docs", "fase3_autenticacion.sql");
  const sql = await readFile(sqlPath, "utf8");
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    await pool.query(sql);
    console.log("Migracion de autenticacion aplicada correctamente.");
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(
    `No se pudo aplicar la migracion: ${error instanceof Error ? error.message : "error desconocido"}`,
  );
  process.exitCode = 1;
});
