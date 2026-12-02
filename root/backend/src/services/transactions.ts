import { createHash } from "crypto"
import type { Pool } from "pg"
import { Types } from "mongoose"
import { Transaction } from "../Mongo/models/Transaction"
import {
    TRANSACTION_DATE_FIELDS,
    TRANSACTION_DECIMAL_FIELDS,
    TRANSACTION_EDITABLE_FIELDS,
    TRANSACTION_FIELDS,
    TRANSACTION_INTEGER_FIELDS,
    TRANSACTION_NUMERIC_FIELDS,
    TRANSACTION_TIME_FIELDS,
    type TransactionField,
    type TransactionPatch,
    type TransactionRecord,
    type TransactionValue,
} from "../transactionData"

export type DatabaseSelection = "all" | "mongo" | "postgres"
type Source = "MongoDB" | "PostgreSQL" | "Both"

interface StoredRecord {
    record: TransactionRecord
    raw: Record<string, unknown>
    mongoId?: string
    postgresCtid?: string
}

export interface TransactionRow extends TransactionRecord {
    _rowId: string
    _mongoId?: string
    _postgresCtid?: string
    source: Source
    replicationStatus: "N/A" | "Synchronized" | "Conflict"
    conflicts: Partial<Record<TransactionField, { mongo: unknown; postgres: unknown }>>
    versions: { mongo?: string; postgres?: string }
}

export interface TransactionPage {
    rows: TransactionRow[]
    total: number
    page: number
    pageSize: number
}

export class TransactionConflictError extends Error {
    readonly status = 409

    constructor(message: string) {
        super(message)
        this.name = "TransactionConflictError"
    }
}

export class TransactionPartialUpdateError extends Error {
    readonly status = 503

    constructor(message: string) {
        super(message)
        this.name = "TransactionPartialUpdateError"
    }
}

const fieldSet = new Set<string>(TRANSACTION_FIELDS)
const editableFieldSet = new Set<string>(TRANSACTION_EDITABLE_FIELDS)
const selectFields = TRANSACTION_FIELDS.map((field) => (
    field === "Order_Date" || field === "Order_Time"
        ? `"${field}"::text AS "${field}"`
        : `"${field}"`
)).join(", ")
const searchFields = TRANSACTION_FIELDS.map((field) => (
    `COALESCE("${field}"::text, '') ILIKE $1`
)).join(" OR ")

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
}

function apiValue(field: TransactionField, value: unknown): TransactionValue {
    if (value === undefined || value === null) return null
    if ((TRANSACTION_NUMERIC_FIELDS as readonly string[]).includes(field)) {
        if (typeof value === "number") return value
        if (typeof value === "string" && value.trim() !== "") {
            const number = Number(value)
            if (Number.isFinite(number)) return number
        }
    }
    return String(value)
}

function toStoredRecord(raw: Record<string, unknown>): StoredRecord {
    const record = {} as TransactionRecord
    for (const field of TRANSACTION_FIELDS) {
        record[field] = apiValue(field, raw[field])
    }
    return {
        record,
        raw,
        ...(raw._id ? { mongoId: String(raw._id) } : {}),
        ...(raw._pgCtid ? { postgresCtid: String(raw._pgCtid) } : {}),
    }
}

function comparisonValue(
    field: TransactionField,
    value: unknown,
    emptyIsNull: boolean,
): string | null {
    if (value === null || value === undefined || (emptyIsNull && value === "")) return null
    if ((TRANSACTION_NUMERIC_FIELDS as readonly string[]).includes(field)) {
        const number = Number(value)
        if (Number.isFinite(number)) return String(number)
    }
    return String(value)
}

function signature(stored: StoredRecord, emptyIsNull: boolean): string {
    return JSON.stringify(TRANSACTION_FIELDS.map((field) => (
        comparisonValue(field, stored.raw[field], emptyIsNull)
    )))
}

function versionHash(stored: StoredRecord): string {
    const snapshot = TRANSACTION_FIELDS.map((field) => [
        Object.prototype.hasOwnProperty.call(stored.raw, field),
        stored.raw[field] ?? null,
    ])
    return createHash("sha256").update(JSON.stringify(snapshot)).digest("hex")
}

function storeKey(stored: StoredRecord): string {
    return stored.mongoId ? `m:${stored.mongoId}` : `p:${stored.postgresCtid}`
}

function conflictFields(
    mongo: StoredRecord,
    postgres: StoredRecord,
): TransactionRow["conflicts"] {
    const conflicts: TransactionRow["conflicts"] = {}
    for (const field of TRANSACTION_FIELDS) {
        if (comparisonValue(field, mongo.raw[field], true) !== comparisonValue(field, postgres.raw[field], true)) {
            conflicts[field] = {
                mongo: mongo.record[field],
                postgres: postgres.record[field],
            }
        }
    }
    return conflicts
}

function createRow(
    mongo: StoredRecord | undefined,
    postgres: StoredRecord | undefined,
    forceConflict = false,
): TransactionRow {
    const displayed = mongo ?? postgres
    if (!displayed) throw new Error("Cannot create a transaction row without a database record")
    const conflicts = mongo && postgres ? conflictFields(mongo, postgres) : {}
    const source: Source = mongo && postgres ? "Both" : mongo ? "MongoDB" : "PostgreSQL"
    const versions: TransactionRow["versions"] = {}
    if (mongo) versions.mongo = versionHash(mongo)
    if (postgres) versions.postgres = versionHash(postgres)
    const rowId = `${mongo ? storeKey(mongo) : ""}|${postgres ? storeKey(postgres) : ""}`

    return {
        ...displayed.record,
        _rowId: rowId,
        ...(mongo?.mongoId ? { _mongoId: mongo.mongoId } : {}),
        ...(postgres?.postgresCtid ? { _postgresCtid: postgres.postgresCtid } : {}),
        source,
        replicationStatus: source !== "Both"
            ? "N/A"
            : forceConflict || Object.keys(conflicts).length > 0
                ? "Conflict"
                : "Synchronized",
        conflicts,
        versions,
    }
}

function sortStored(records: StoredRecord[]): StoredRecord[] {
    return records.sort((left, right) => (
        (left.mongoId ?? left.postgresCtid ?? "").localeCompare(
            right.mongoId ?? right.postgresCtid ?? "",
        )
    ))
}

function compareNullableText(left: unknown, right: unknown): number {
    if (left === null || left === undefined) return right == null ? 0 : 1
    if (right === null || right === undefined) return -1
    return String(left).localeCompare(String(right))
}

function mergeRecords(mongoRecords: StoredRecord[], postgresRecords: StoredRecord[]): TransactionRow[] {
    const mongoById = new Map<string, StoredRecord[]>()
    const postgresById = new Map<string, StoredRecord[]>()
    for (const stored of mongoRecords) {
        const id = String(stored.record.Transaction_ID)
        mongoById.set(id, [...(mongoById.get(id) ?? []), stored])
    }
    for (const stored of postgresRecords) {
        const id = String(stored.record.Transaction_ID)
        postgresById.set(id, [...(postgresById.get(id) ?? []), stored])
    }

    const ids = new Set([...mongoById.keys(), ...postgresById.keys()])
    const rows: TransactionRow[] = []
    for (const id of ids) {
        const mongo = sortStored(mongoById.get(id) ?? [])
        const postgres = sortStored(postgresById.get(id) ?? [])
        const unmatchedPostgres = new Set(postgres)
        const unmatchedMongo: StoredRecord[] = []

        for (const mongoRecord of mongo) {
            const mongoSignature = signature(mongoRecord, true)
            const match = postgres.find((postgresRecord) => (
                unmatchedPostgres.has(postgresRecord)
                && signature(postgresRecord, true) === mongoSignature
            ))
            if (match) {
                unmatchedPostgres.delete(match)
                rows.push(createRow(mongoRecord, match))
            } else {
                unmatchedMongo.push(mongoRecord)
            }
        }

        const remainingMongo = unmatchedMongo
        const remainingPostgres = postgres.filter((record) => unmatchedPostgres.has(record))
        const sharedCount = Math.min(remainingMongo.length, remainingPostgres.length)
        for (let index = 0; index < sharedCount; index += 1) {
            rows.push(createRow(remainingMongo[index], remainingPostgres[index], true))
        }
        for (const record of remainingMongo.slice(sharedCount)) rows.push(createRow(record, undefined))
        for (const record of remainingPostgres.slice(sharedCount)) rows.push(createRow(undefined, record))
    }

    return rows.sort((left, right) => (
        String(left.Transaction_ID).localeCompare(String(right.Transaction_ID))
        || left._rowId.localeCompare(right._rowId)
    ))
}

function mongoSearchFilter(search: string): Record<string, unknown> {
    if (!search) return {}
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    return {
        $or: TRANSACTION_FIELDS.map((field) => ({
            [field]: { $regex: escaped, $options: "i" },
        })),
    }
}

async function findMongo(search: string): Promise<StoredRecord[]> {
    const documents = await Transaction.find(mongoSearchFilter(search))
        .sort({ Transaction_ID: 1, _id: 1 })
        .lean()
        .exec()
    return documents.map((document) => toStoredRecord(document as unknown as Record<string, unknown>))
}

async function findMongoByIds(ids: string[]): Promise<StoredRecord[]> {
    if (!ids.length) return []
    const documents = await Transaction.find({ Transaction_ID: { $in: ids } })
        .sort({ Transaction_ID: 1, _id: 1 })
        .lean()
        .exec()
    return documents.map((document) => toStoredRecord(document as unknown as Record<string, unknown>))
}

async function findPostgres(
    pool: Pool,
    search: string,
    page?: number,
    pageSize?: number,
): Promise<{ rows: StoredRecord[]; total: number }> {
    const where = search
        ? `WHERE (${searchFields})`
        : `WHERE "Transaction_ID" IS NOT NULL`
    const values: unknown[] = search ? [`%${search}%`] : []
    const countResult = await pool.query(
        `SELECT count(*)::int AS total FROM public.transactions ${where}`,
        values,
    )
    let pagination = ""
    if (page !== undefined && pageSize !== undefined) {
        values.push(pageSize, page * pageSize)
        pagination = `LIMIT $${values.length - 1} OFFSET $${values.length}`
    }
    const result = await pool.query(
        `SELECT ctid::text AS "_pgCtid", ${selectFields}
         FROM public.transactions ${where}
         ORDER BY "Order_Year" DESC NULLS LAST, "Order_Date" ASC NULLS LAST,
                  "Order_Time" ASC NULLS LAST, "Transaction_ID", ctid
         ${pagination}`,
        values,
    )
    return {
        rows: result.rows.map((row: Record<string, unknown>) => toStoredRecord(row)),
        total: Number(countResult.rows[0].total),
    }
}

async function findPostgresByIds(pool: Pool, ids: string[]): Promise<StoredRecord[]> {
    if (!ids.length) return []
    const result = await pool.query(
        `SELECT ctid::text AS "_pgCtid", ${selectFields}
         FROM public.transactions
         WHERE "Transaction_ID" = ANY($1::text[])
         ORDER BY "Transaction_ID", ctid`,
        [ids],
    )
    return result.rows.map((row: Record<string, unknown>) => toStoredRecord(row))
}

async function findMongoPage(
    search: string,
    page: number,
    pageSize: number,
): Promise<{ rows: StoredRecord[]; total: number }> {
    const filter = mongoSearchFilter(search)
    const [total, documents] = await Promise.all([
        Transaction.countDocuments(filter),
        Transaction.find(filter)
            .sort({
                Order_Year: -1,
                Order_Date: 1,
                Order_Time: 1,
                Transaction_ID: 1,
                _id: 1,
            })
            .skip(page * pageSize)
            .limit(pageSize)
            .lean()
            .exec(),
    ])
    return {
        rows: documents.map((document) => toStoredRecord(document as unknown as Record<string, unknown>)),
        total,
    }
}

export async function findTransactions(
    pool: Pool,
    database: DatabaseSelection,
    search: string,
    page: number,
    pageSize: number,
): Promise<TransactionPage> {
    if (database === "all") {
        const [matchingMongo, matchingPostgres] = await Promise.all([
            findMongo(search),
            findPostgres(pool, search),
        ])
        const ids = [...new Set([
            ...matchingMongo.map((entry) => String(entry.record.Transaction_ID)),
            ...matchingPostgres.rows.map((entry) => String(entry.record.Transaction_ID)),
        ])]
        const [mongoRows, postgresRows] = await Promise.all([
            findMongoByIds(ids),
            findPostgresByIds(pool, ids),
        ])
        const combined = mergeRecords(mongoRows, postgresRows)
        combined.sort((left, right) => {
            const leftYear = left.Order_Year === null ? null : Number(left.Order_Year)
            const rightYear = right.Order_Year === null ? null : Number(right.Order_Year)
            if (leftYear === null && rightYear !== null) return 1
            if (rightYear === null && leftYear !== null) return -1
            const yearOrder = leftYear === null || rightYear === null ? 0 : rightYear - leftYear
            return yearOrder
                || compareNullableText(left.Order_Date, right.Order_Date)
                || compareNullableText(left.Order_Time, right.Order_Time)
                || String(left.Transaction_ID).localeCompare(String(right.Transaction_ID))
                || left._rowId.localeCompare(right._rowId)
        })
        return {
            rows: combined.slice(page * pageSize, (page + 1) * pageSize),
            total: combined.length,
            page,
            pageSize,
        }
    }

    const selected = database === "mongo"
        ? await findMongoPage(search, page, pageSize)
        : await findPostgres(pool, search, page, pageSize)
    const ids = [...new Set(selected.rows.map((entry) => String(entry.record.Transaction_ID)))]
    const [mongoRows, postgresRows] = await Promise.all([
        findMongoByIds(ids),
        findPostgresByIds(pool, ids),
    ])
    const selectedKeys = new Set(selected.rows.map(storeKey))
    const relatedRows = mergeRecords(mongoRows, postgresRows).filter((row) => (
        database === "mongo"
            ? row._mongoId !== undefined && selectedKeys.has(`m:${row._mongoId}`)
            : row._postgresCtid !== undefined && selectedKeys.has(`p:${row._postgresCtid}`)
    ))
    const recordsByKey = new Map(
        (database === "mongo" ? mongoRows : postgresRows).map((stored) => [
            storeKey(stored),
            stored.record,
        ]),
    )
    const selectedRows = relatedRows.map((row) => {
        const key = database === "mongo" ? `m:${row._mongoId}` : `p:${row._postgresCtid}`
        const record = recordsByKey.get(key)
        return record ? { ...row, ...record } : row
    })
    const selectedOrder = new Map(selected.rows.map((stored, index) => [storeKey(stored), index]))
    selectedRows.sort((left, right) => {
        const leftKey = database === "mongo" ? `m:${left._mongoId}` : `p:${left._postgresCtid}`
        const rightKey = database === "mongo" ? `m:${right._mongoId}` : `p:${right._postgresCtid}`
        return (selectedOrder.get(leftKey) ?? 0) - (selectedOrder.get(rightKey) ?? 0)
    })
    return {
        rows: selectedRows,
        total: selected.total,
        page,
        pageSize,
    }
}

function validatePatch(input: unknown): TransactionPatch {
    if (!isRecord(input) || Object.keys(input).length === 0) {
        throw new TypeError("values must contain at least one editable field")
    }
    const patch: TransactionPatch = {}
    for (const [name, rawValue] of Object.entries(input)) {
        if (!fieldSet.has(name)) throw new TypeError(`Unknown transaction field: ${name}`)
        if (!editableFieldSet.has(name)) throw new TypeError(`${name} cannot be changed`)
        const field = name as Exclude<TransactionField, "Transaction_ID">
        if (rawValue === null || rawValue === "") {
            patch[field] = null
        } else if ((TRANSACTION_NUMERIC_FIELDS as readonly string[]).includes(field)) {
            const number = typeof rawValue === "number" ? rawValue : Number(rawValue)
            if (!Number.isFinite(number)) throw new TypeError(`${field} must be a valid number`)
            if ((TRANSACTION_INTEGER_FIELDS as readonly string[]).includes(field) && !Number.isInteger(number)) {
                throw new TypeError(`${field} must be an integer`)
            }
            patch[field] = number
        } else if ((TRANSACTION_DATE_FIELDS as readonly string[]).includes(field)) {
            if (typeof rawValue !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(rawValue)
                || Number.isNaN(Date.parse(`${rawValue}T00:00:00Z`))) {
                throw new TypeError(`${field} must use YYYY-MM-DD format`)
            }
            patch[field] = rawValue
        } else if ((TRANSACTION_TIME_FIELDS as readonly string[]).includes(field)) {
            if (typeof rawValue !== "string" || !/^\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?$/.test(rawValue)) {
                throw new TypeError(`${field} must use HH:MM:SS format`)
            }
            patch[field] = rawValue
        } else if (typeof rawValue === "string") {
            patch[field] = rawValue
        } else {
            throw new TypeError(`${field} must be a string or null`)
        }
    }
    return patch
}

function readVersions(input: unknown): { mongo?: string; postgres?: string } {
    if (!isRecord(input)) throw new TypeError("versions must be an object")
    const versions: { mongo?: string; postgres?: string } = {}
    for (const database of ["mongo", "postgres"] as const) {
        const value = input[database]
        if (value !== undefined) {
            if (typeof value !== "string" || !/^[0-9a-f]{64}$/i.test(value)) {
                throw new TypeError(`${database} version must be a SHA-256 record token`)
            }
            versions[database] = value
        }
    }
    if (!versions.mongo && !versions.postgres) throw new TypeError("At least one database version is required")
    return versions
}

function readMongoId(value: unknown): Types.ObjectId {
    if (typeof value !== "string" || !/^[0-9a-f]{24}$/i.test(value)) {
        throw new TypeError("mongoId must be a MongoDB ObjectId")
    }
    return new Types.ObjectId(value)
}

function readPostgresCtid(value: unknown): string {
    if (typeof value !== "string" || !/^\(\d+,\d+\)$/.test(value)) {
        throw new TypeError("postgresCtid is invalid")
    }
    return value
}

function snapshotFilter(raw: Record<string, unknown>): Record<string, unknown> {
    const filter: Record<string, unknown> = {}
    for (const field of TRANSACTION_FIELDS) {
        filter[field] = Object.prototype.hasOwnProperty.call(raw, field)
            ? raw[field]
            : { $exists: false }
    }
    return filter
}

function mongoPatch(patch: TransactionPatch): Record<string, string | null> {
    return Object.fromEntries(Object.entries(patch).map(([field, value]) => [
        field,
        value === null ? null : String(value),
    ]))
}

function postgresPatch(patch: TransactionPatch): Record<string, string | number | null> {
    return Object.fromEntries(Object.entries(patch).map(([field, value]) => [
        field,
        (TRANSACTION_DECIMAL_FIELDS as readonly string[]).includes(field) && value !== null
            ? String(value)
            : value,
    ]))
}

export async function updateTransaction(
    pool: Pool,
    input: unknown,
): Promise<{ status: "complete" }> {
    if (!isRecord(input)) throw new TypeError("request body must be an object")
    const patch = validatePatch(input.values)
    const versions = readVersions(input.versions)
    const mongoId = versions.mongo ? readMongoId(input.mongoId) : undefined
    const postgresCtid = versions.postgres ? readPostgresCtid(input.postgresCtid) : undefined

    let mongoRaw: Record<string, unknown> | null = null
    let postgresRaw: Record<string, unknown> | null = null
    if (mongoId) {
        mongoRaw = await Transaction.collection.findOne({ _id: mongoId })
        if (!mongoRaw || versionHash(toStoredRecord(mongoRaw)) !== versions.mongo) {
            throw new TransactionConflictError("The MongoDB transaction changed. Refresh and retry.")
        }
    }
    if (postgresCtid) {
        const result = await pool.query(
            `SELECT ctid::text AS "_pgCtid", ${selectFields}
             FROM public.transactions WHERE ctid = $1::tid`,
            [postgresCtid],
        )
        postgresRaw = result.rows[0] ?? null
        if (!postgresRaw || versionHash(toStoredRecord(postgresRaw)) !== versions.postgres) {
            throw new TransactionConflictError("The PostgreSQL transaction changed. Refresh and retry.")
        }
    }

    if (mongoRaw && mongoId) {
        const result = await Transaction.collection.updateOne(
            { _id: mongoId, ...snapshotFilter(mongoRaw) },
            { $set: mongoPatch(patch) },
        )
        if (result.matchedCount !== 1) {
            throw new TransactionConflictError("The MongoDB transaction changed before it could be updated.")
        }
    }

    if (postgresRaw && postgresCtid) {
        const patchEntries = Object.entries(postgresPatch(patch))
        const values: unknown[] = [postgresCtid]
        const assignments = patchEntries.map(([field, value]) => {
            values.push(value)
            return `"${field}" = $${values.length}`
        })
        const conditions = TRANSACTION_FIELDS.map((field) => {
            values.push(postgresRaw?.[field] ?? null)
            return `"${field}" IS NOT DISTINCT FROM $${values.length}`
        })
        let result
        try {
            result = await pool.query(
                `UPDATE public.transactions
                 SET ${assignments.join(", ")}
                 WHERE ctid = $1::tid AND ${conditions.join(" AND ")}`,
                values,
            )
        } catch (error) {
            if (mongoRaw) {
                throw new TransactionPartialUpdateError(
                    "MongoDB was updated, but PostgreSQL failed to apply the change. Refresh and reconcile this record.",
                )
            }
            throw error
        }
        if (result.rowCount !== 1) {
            const message = mongoRaw
                ? "MongoDB was updated, but PostgreSQL changed before it could be updated. Refresh and reconcile this record."
                : "The PostgreSQL transaction changed before it could be updated. Refresh and retry."
            if (mongoRaw) throw new TransactionPartialUpdateError(message)
            throw new TransactionConflictError(message)
        }
    }

    return { status: "complete" }
}

export function validateDatabaseSelection(value: unknown): DatabaseSelection {
    if (value === undefined || value === "all") return "all"
    if (value === "mongo" || value === "postgres") return value
    throw new TypeError("database must be all, mongo, or postgres")
}

export function validatePage(value: unknown, fallback: number, max: number): number {
    if (value === undefined) return fallback
    const parsed = Number(value)
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > max) {
        throw new TypeError("Invalid pagination parameter")
    }
    return parsed
}

