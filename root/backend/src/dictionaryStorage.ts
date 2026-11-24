import type { Pool } from "pg"
import { DICTIONARY_FIELDS } from "./dictionaryData"

const expectedColumnTypes: Record<string, string> = {
    Column_Name: "text",
    Description: "text",
    Data_Type: "text",
    Example_Value: "text",
    Business_Meaning: "text",
}

export async function initializeDictionaryStorage(pool: Pool): Promise<void> {
    const columnResult = await pool.query(
        `SELECT column_name, data_type
         FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'datafiles'`,
    )
    const actualColumns = new Map(
        columnResult.rows.map((row: { column_name: string; data_type: string }) => [
            row.column_name,
            row.data_type,
        ]),
    )
    for (const field of DICTIONARY_FIELDS) {
        const actualType = actualColumns.get(field)
        if (actualType !== expectedColumnTypes[field]) {
            throw new Error(
                `public.datafiles.${field} must have type ${expectedColumnTypes[field]}; found ${actualType ?? "missing"}`,
            )
        }
    }

    const invalidIdentifiers = await pool.query(
        `SELECT "Column_Name", count(*)::int AS occurrences
         FROM public.datafiles
         GROUP BY "Column_Name"
         HAVING "Column_Name" IS NULL OR count(*) > 1
         LIMIT 1`,
    )
    if (invalidIdentifiers.rowCount) {
        throw new Error("public.datafiles contains a missing or duplicate Column_Name")
    }

    const client = await pool.connect()
    try {
        await client.query("BEGIN")
        await client.query(`
            CREATE TABLE IF NOT EXISTS dictionary_replication_operations (
                operation_id UUID PRIMARY KEY,
                column_name TEXT NOT NULL,
                request_hash TEXT NOT NULL,
                payload JSONB NOT NULL,
                example_value_kind TEXT,
                expected_mongo_version INTEGER,
                expected_postgres_snapshot JSONB,
                target_mongo BOOLEAN NOT NULL,
                target_postgres BOOLEAN NOT NULL,
                mongo_done BOOLEAN NOT NULL DEFAULT false,
                postgres_done BOOLEAN NOT NULL DEFAULT false,
                status TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'complete', 'conflict', 'resolved')),
                attempt_count INTEGER NOT NULL DEFAULT 0,
                last_error TEXT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
            )
        `)
        await client.query(`
            CREATE INDEX IF NOT EXISTS dictionary_replication_pending
            ON dictionary_replication_operations (created_at)
            WHERE status = 'pending'
        `)
        await client.query("COMMIT")
    } catch (error) {
        await client.query("ROLLBACK")
        throw error
    } finally {
        client.release()
    }
}
