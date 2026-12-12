import { pool } from "../config/database.js";
import { evaluate, type Rejection, type Rule, type Scope } from "../domain/quota.js";

const MONTH_START = `(date_trunc('month', now() AT TIME ZONE 'UTC'))::date`;

export interface ReserveInput {
  accountId: string;
  externalUserId: string;
  units: number;
  requestId: string;
  ttlSeconds: number;
}

interface ReservationRow {
  id: string;
  user_id: string;
  reserved_units: number;
  status: string;
  rejection_scope: Scope | null;
  rejection_rule: Rule | null;
  expires_at: Date;
}

function toResult(row: ReservationRow, replayed: boolean) {
  const rejection: Rejection | null =
    row.status === "rejected"
      ? { scope: row.rejection_scope!, rule: row.rejection_rule! }
      : null;

  return {
    kind: "reservation" as const,
    accepted: rejection === null,
    reservationId: row.id,
    status: row.status,
    expiresAt: rejection ? null : row.expires_at.toISOString(),
    rejection,
    replayed,
  };
}

export async function reserveUnits(input: ReserveInput) {
  const { accountId, externalUserId, units, requestId, ttlSeconds } = input;
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const userRes = await client.query<{ id: string }>(
      `SELECT id FROM users WHERE account_id = $1 AND external_user_id = $2`,
      [accountId, externalUserId]
    );
    const userId = userRes.rows[0]?.id;
    if (!userId) {
      await client.query("ROLLBACK");
      return { kind: "user_not_found" as const };
    }

    await client.query(
      `INSERT INTO usage_counters (account_id, user_id, month_start)
       VALUES ($1, NULL, ${MONTH_START}), ($1, $2, ${MONTH_START})
       ON CONFLICT DO NOTHING`,
      [accountId, userId]
    );

    // Same lock order as consumeUnits: account first, then user.
    const lock = async (filter: string, params: string[]) => {
      const res = await client.query<{ consumed_units: number; reserved_units: number }>(
        `SELECT consumed_units, reserved_units FROM usage_counters
         WHERE account_id = $1 AND ${filter} AND month_start = ${MONTH_START}
         FOR UPDATE`,
        params
      );
      return res.rows[0]!;
    };
    const accountCounter = await lock("user_id IS NULL", [accountId]);
    const userCounter = await lock("user_id = $2", [accountId, userId]);

    const previous = await client.query<ReservationRow>(
      `SELECT * FROM usage_reservations WHERE account_id = $1 AND request_id = $2`,
      [accountId, requestId]
    );
    const found = previous.rows[0];
    if (found) {
      await client.query("COMMIT");
      if (found.user_id !== userId || found.reserved_units !== units) {
        return { kind: "request_id_conflict" as const };
      }
      return toResult(found, true);
    }

    const limits = (
      await client.query<{
        account_allowance: number;
        account_max: number;
        user_allowance: number;
        user_max: number;
      }>(
        `SELECT ap.monthly_allowance AS account_allowance,
                ap.max_units_per_request AS account_max,
                up.monthly_allowance AS user_allowance,
                up.max_units_per_request AS user_max
         FROM accounts a
         JOIN plans ap ON ap.id = a.plan_id
         JOIN users u ON u.id = $2 AND u.account_id = a.id
         JOIN plans up ON up.id = u.plan_id
         WHERE a.id = $1`,
        [accountId, userId]
      )
    ).rows[0]!;

    const rejection = evaluate(
      units,
      {
        monthlyAllowance: limits.account_allowance,
        maxUnitsPerRequest: limits.account_max,
        consumedUnits: accountCounter.consumed_units,
        reservedUnits: accountCounter.reserved_units,
      },
      {
        monthlyAllowance: limits.user_allowance,
        maxUnitsPerRequest: limits.user_max,
        consumedUnits: userCounter.consumed_units,
        reservedUnits: userCounter.reserved_units,
      }
    );

    if (!rejection) {
      await client.query(
        `UPDATE usage_counters SET reserved_units = reserved_units + $3
         WHERE account_id = $1 AND month_start = ${MONTH_START}
           AND (user_id IS NULL OR user_id = $2)`,
        [accountId, userId, units]
      );
    }

    const inserted = await client.query<ReservationRow>(
      `INSERT INTO usage_reservations (
         account_id, user_id, request_id, month_start, reserved_units,
         status, rejection_scope, rejection_rule, expires_at
       )
       VALUES ($1, $2, $3, ${MONTH_START}, $4, $5, $6, $7,
               now() + make_interval(secs => $8))
       RETURNING *`,
      [
        accountId,
        userId,
        requestId,
        units,
        rejection ? "rejected" : "pending",
        rejection?.scope ?? null,
        rejection?.rule ?? null,
        ttlSeconds,
      ]
    );

    await client.query("COMMIT");
    return toResult(inserted.rows[0]!, false);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
