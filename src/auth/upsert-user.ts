#!/usr/bin/env node
import "dotenv/config";
import pg from "pg";
import { hashPassword, verifyPassword } from "./password.js";

const { Pool } = pg;

interface ProvisionInput {
  username: string;
  password: string;
  role: string;
}

async function readHiddenPassword(): Promise<string> {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") {
    throw new Error("La captura interactiva de contrasena requiere una terminal");
  }
  process.stdout.write("Contrasena: ");
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding("utf8");
  return new Promise<string>((resolve, reject) => {
    let password = "";
    const finish = (): void => {
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdout.write("\n");
    };
    process.stdin.on("data", (chunk: string) => {
      for (const character of chunk) {
        if (character === "\u0003") {
          finish();
          reject(new Error("Captura cancelada"));
          return;
        }
        if (character === "\r" || character === "\n") {
          finish();
          resolve(password);
          return;
        }
        if (character === "\u007f" || character === "\b") {
          password = password.slice(0, -1);
        } else {
          password += character;
        }
      }
    });
  });
}

async function readInput(): Promise<ProvisionInput> {
  if (process.stdin.isTTY) {
    const username = process.env.AUTH_CREATE_USERNAME?.trim().toLowerCase();
    const role = process.env.AUTH_CREATE_ROLE?.trim().toLowerCase() || "administrador";
    if (!username) throw new Error("Falta la variable AUTH_CREATE_USERNAME");
    if (!/^[a-z0-9._-]{3,100}$/.test(username)) {
      throw new Error("El nombre de usuario tiene un formato invalido");
    }
    if (!/^[a-z0-9_-]{3,30}$/.test(role)) {
      throw new Error("El rol tiene un formato invalido");
    }
    return { username, password: await readHiddenPassword(), role };
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 2_048) throw new Error("La entrada excede el tamano permitido");
    chunks.push(buffer);
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("Se esperaba una entrada JSON valida por stdin");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("La entrada de aprovisionamiento es invalida");
  }
  const candidate = value as Record<string, unknown>;
  if (Object.keys(candidate).some((key) => !["username", "password", "role"].includes(key))) {
    throw new Error("La entrada contiene campos no permitidos");
  }
  if (
    typeof candidate.username !== "string" ||
    typeof candidate.password !== "string" ||
    typeof candidate.role !== "string"
  ) {
    throw new Error("username, password y role son obligatorios");
  }
  const username = candidate.username.trim().toLowerCase();
  const role = candidate.role.trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,100}$/.test(username)) {
    throw new Error("El nombre de usuario tiene un formato invalido");
  }
  if (!/^[a-z0-9_-]{3,30}$/.test(role)) {
    throw new Error("El rol tiene un formato invalido");
  }
  return { username, password: candidate.password, role };
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error("Falta la variable de entorno DATABASE_URL");
  const input = await readInput();
  const passwordHash = await hashPassword(input.password);
  const pool = new Pool({ connectionString: databaseUrl });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const roleResult = await client.query<{ id_rol: number }>(
      "SELECT id_rol FROM rol WHERE nombre = $1 LIMIT 1",
      [input.role],
    );
    const roleId = roleResult.rows[0]?.id_rol;
    if (!roleId) throw new Error(`El rol '${input.role}' no existe`);
    const accountResult = await client.query<{ id_cuenta: string }>(
      `INSERT INTO cuenta_acceso (nombre_usuario, password_hash, id_rol, activa)
       VALUES ($1, $2, $3, TRUE)
       ON CONFLICT (nombre_usuario) DO UPDATE
         SET password_hash = EXCLUDED.password_hash,
             id_rol = EXCLUDED.id_rol,
             activa = TRUE
       RETURNING id_cuenta::text`,
      [input.username, passwordHash, roleId],
    );
    const accountId = accountResult.rows[0]?.id_cuenta;
    if (!accountId) throw new Error("No fue posible guardar la cuenta");
    await client.query("DELETE FROM sesion_autenticacion WHERE id_cuenta = $1", [accountId]);
    await client.query("COMMIT");

    const verification = await client.query<{
      password_hash: string;
      activa: boolean;
      rol: string;
    }>(
      `SELECT c.password_hash, c.activa, r.nombre AS rol
         FROM cuenta_acceso c
         JOIN rol r ON r.id_rol = c.id_rol
        WHERE c.id_cuenta = $1`,
      [accountId],
    );
    const account = verification.rows[0];
    const passwordValid = account
      ? await verifyPassword(input.password, account.password_hash)
      : false;
    if (!account?.activa || account.rol !== input.role || !passwordValid) {
      throw new Error("La verificacion posterior del acceso no fue satisfactoria");
    }
    console.log(`Cuenta '${input.username}' habilitada con el rol '${input.role}'.`);
    console.log("La contrasena fue verificada y las sesiones anteriores fueron revocadas.");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(
    `No se pudo aprovisionar la cuenta: ${error instanceof Error ? error.message : "error desconocido"}`,
  );
  process.exitCode = 1;
});
