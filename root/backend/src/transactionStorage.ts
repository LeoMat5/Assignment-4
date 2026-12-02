import type { Pool } from "pg"
import {
    TRANSACTION_DATE_FIELDS,
    TRANSACTION_DECIMAL_FIELDS,
    TRANSACTION_FIELDS,
    TRANSACTION_INTEGER_FIELDS,
    TRANSACTION_TIME_FIELDS,
} from "./transactionData"

const dateFields = new Set<string>(TRANSACTION_DATE_FIELDS)
const decimalFields = new Set<string>(TRANSACTION_DECIMAL_FIELDS)
const integerFields = new Set<string>(TRANSACTION_INTEGER_FIELDS)
const timeFields = new Set<string>(TRANSACTION_TIME_FIELDS)
const textFields = new Set<string>(TRANSACTION_FIELDS.filter(
    (field) => !dateFields.has(field)
        && !timeFields.has(field)
        && !integerFields.has(field)
        && !decimalFields.has(field),
))

export async function validateTransactionStorage(pool: Pool): Promise<void> {
    const result = await pool.query(
        `SELECT column_name, data_type
         FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'transactions'`,
    )
    const actualTypes = new Map(
        result.rows.map((row: { column_name: string; data_type: string }) => [
            row.column_name,
            row.data_type,
        ]),
    )
    for (const field of TRANSACTION_FIELDS) {
        const actual = actualTypes.get(field)
        let valid = false
        if (textFields.has(field)) valid = actual === "text"
        else if (dateFields.has(field)) valid = actual === "date"
        else if (timeFields.has(field)) valid = actual === "time without time zone"
        else if (integerFields.has(field)) valid = actual === "integer"
        else if (decimalFields.has(field)) valid = actual === "numeric"
        if (!valid) {
            throw new Error(
                `public.transactions.${field} has an unexpected type: ${actual ?? "missing"}`,
            )
        }
    }
}
