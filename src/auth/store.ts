import type { Pool } from "pg";

export interface AuthAccount {
  id: string;
  username: string;
  passwordHash: string;
  role: string;
  active: boolean;
}

export interface AuthenticatedUser {
  id: string;
  username: string;
  role: string;
}

export interface DashboardSummary {
  miembros: number;
  miembrosActivos: number;
  miembrosEnRiesgo: number;
  ultimaActividad: string | null;
}

export interface AuthStore {
  findAccount(username: string): Promise<AuthAccount | null>;
  createSession(tokenHash: string, accountId: string, expiresAt: Date): Promise<void>;
  findSession(tokenHash: string): Promise<AuthenticatedUser | null>;
  revokeSession(tokenHash: string): Promise<void>;
  recordSuccessfulLogin(accountId: string): Promise<void>;
  deleteExpiredSessions(): Promise<void>;
  getDashboardSummary(): Promise<DashboardSummary>;
  findMemberConsent(id: string): Promise<boolean | null>;
  close(): Promise<void>;
}

export class PostgresAuthStore implements AuthStore {
  constructor(private readonly pool: Pool) {}

  async findAccount(username: string): Promise<AuthAccount | null> {
    const result = await this.pool.query<{
      id_cuenta: string;
      nombre_usuario: string;
      password_hash: string;
      rol: string;
      activa: boolean;
    }>(
      `SELECT c.id_cuenta::text, c.nombre_usuario, c.password_hash,
              r.nombre AS rol, c.activa
         FROM cuenta_acceso c
         JOIN rol r ON r.id_rol = c.id_rol
        WHERE c.nombre_usuario = $1
        LIMIT 1`,
      [username],
    );
    const row = result.rows[0];
    return row
      ? {
          id: row.id_cuenta,
          username: row.nombre_usuario,
          passwordHash: row.password_hash,
          role: row.rol,
          active: row.activa,
        }
      : null;
  }

  async createSession(tokenHash: string, accountId: string, expiresAt: Date): Promise<void> {
    await this.pool.query(
      `INSERT INTO sesion_autenticacion (token_hash, id_cuenta, expira_en)
       VALUES ($1, $2, $3)`,
      [tokenHash, accountId, expiresAt],
    );
  }

  async findSession(tokenHash: string): Promise<AuthenticatedUser | null> {
    const result = await this.pool.query<{
      id_cuenta: string;
      nombre_usuario: string;
      rol: string;
    }>(
      `UPDATE sesion_autenticacion s
          SET ultimo_uso_en = CURRENT_TIMESTAMP
         FROM cuenta_acceso c, rol r
        WHERE s.token_hash = $1
          AND s.expira_en > CURRENT_TIMESTAMP
          AND c.id_cuenta = s.id_cuenta
          AND c.activa = TRUE
          AND r.id_rol = c.id_rol
      RETURNING c.id_cuenta::text, c.nombre_usuario, r.nombre AS rol`,
      [tokenHash],
    );
    const row = result.rows[0];
    return row ? { id: row.id_cuenta, username: row.nombre_usuario, role: row.rol } : null;
  }

  async revokeSession(tokenHash: string): Promise<void> {
    await this.pool.query("DELETE FROM sesion_autenticacion WHERE token_hash = $1", [tokenHash]);
  }

  async recordSuccessfulLogin(accountId: string): Promise<void> {
    await this.pool.query(
      "UPDATE cuenta_acceso SET ultimo_acceso_en = CURRENT_TIMESTAMP WHERE id_cuenta = $1",
      [accountId],
    );
  }

  async deleteExpiredSessions(): Promise<void> {
    await this.pool.query(
      "DELETE FROM sesion_autenticacion WHERE expira_en <= CURRENT_TIMESTAMP",
    );
  }

  async getDashboardSummary(): Promise<DashboardSummary> {
    const result = await this.pool.query<{
      miembros: number;
      miembros_activos: number;
      miembros_en_riesgo: number;
      ultima_actividad: Date | string | null;
    }>(
      `SELECT COUNT(*)::int AS miembros,
              COUNT(*) FILTER (WHERE m.estatus = 'activo')::int AS miembros_activos,
              COUNT(*) FILTER (WHERE m.estatus = 'en_riesgo')::int AS miembros_en_riesgo,
              MAX(mm.ultima_actividad) AS ultima_actividad
         FROM miembro m
         LEFT JOIN metricas_miembro mm ON mm.id_usuario = m.id_usuario`,
    );
    const row = result.rows[0];
    return {
      miembros: row?.miembros ?? 0,
      miembrosActivos: row?.miembros_activos ?? 0,
      miembrosEnRiesgo: row?.miembros_en_riesgo ?? 0,
      ultimaActividad: row?.ultima_actividad
        ? new Date(row.ultima_actividad).toISOString().slice(0, 10)
        : null,
    };
  }

  async findMemberConsent(id: string): Promise<boolean | null> {
    const result = await this.pool.query<{ consentimiento_datos: boolean }>(
      "SELECT consentimiento_datos FROM miembro WHERE id_usuario = $1 LIMIT 1",
      [id],
    );
    return result.rows[0]?.consentimiento_datos ?? null;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
