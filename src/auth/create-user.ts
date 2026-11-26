#!/usr/bin/env node
import "dotenv/config";
import pg from "pg";
import { hashPassword } from "./password.js";

const { Pool } = pg;

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Falta la variable de entorno ${name}`);
  return value;
}

async function main(): Promise<void> {
  const databaseUrl = required("DATABASE_URL");
  const username = required("AUTH_INITIAL_USERNAME").toLowerCase();
  const password = required("AUTH_INITIAL_PASSWORD");
  const role = process.env.AUTH_INITIAL_ROLE?.trim().toLowerCase() || "administrador";
  if (!/^[a-z0-9._-]{3,100}$/.test(username)) {
    throw new Error(
      "AUTH_INITIAL_USERNAME solo admite letras minusculas, numeros, punto, guion y guion bajo",
    );
  }

  const passwordHash = await hashPassword(password);
  const pool = new Pool({ connectionString: databaseUrl });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const roleResult = await client.query<{ id_rol: number }>(
      "SELECT id_rol FROM rol WHERE nombre = $1",
      [role],
    );
    const roleId = roleResult.rows[0]?.id_rol;
    if (!roleId) throw new Error(`El rol '${role}' no existe; ejecuta primero auth:migrate`);
    await client.query(
      `INSERT INTO cuenta_acceso (nombre_usuario, password_hash, id_rol, activa)
       VALUES ($1, $2, $3, TRUE)`,
      [username, passwordHash, roleId],
    );
    await client.query("COMMIT");
    console.log(`Cuenta '${username}' creada con el rol '${role}'.`);
    console.log("Retira AUTH_INITIAL_PASSWORD del entorno antes de iniciar el servidor.");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    const code = (error as { code?: string }).code;
    if (code === "23505") throw new Error(`La cuenta '${username}' ya existe`);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(
    `No se pudo crear la cuenta: ${error instanceof Error ? error.message : "error desconocido"}`,
  );
  process.exitCode = 1;
});
