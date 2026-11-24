import { createHash } from "crypto"
import type { Pool, PoolClient } from "pg"
import { DataFile } from "../Mongo/models/DataFile"
import {
    DICTIONARY_FIELDS,
    EDITABLE_DICTIONARY_FIELDS,
    type DictionaryRecord,
    type DictionaryScalar,
    type EditableDictionaryField,
} from "../dictionaryData"

export type DatabaseSelection = "all" | "mongo" | "postgres"
type SourceName = "MongoDB" | "PostgreSQL" | "Both"
type ExampleValueKind = "date" | "number" | "string" | "null" | null
type UpdateValues = Partial<Pick<DictionaryRecord, EditableDictionaryField>>
type VersionSnapshot = { mongo?: number; postgres?: string }

interface SourceRecord {
    record: DictionaryRecord
    version: number | string
    mongoId?: string
    postgresSnapshot?: Record<string, unknown>
}

interface ReplicationOperation {
    operation_id: string
    column_name: string
    request_hash: string
    payload: UpdateValues
    example_value_kind: ExampleValueKind
    expected_mongo_version: number | null
    expected_postgres_snapshot: Record<string, unknown> | null
    target_mongo: boolean
    target_postgres: boolean
    mongo_done: boolean
    postgres_done: boolean
    status: "pending" | "complete" | "conflict"
    attempt_count: number
    last_error: string | null
}

export class DictionaryConflictError extends Error {
    readonly status = 409

    constructor(message: string) {
        super(message)
        this.name = "DictionaryConflictError"
    }
}

export class ReplicationPendingError extends Error {
    readonly status = 503

    constructor(readonly operationId: string, message: string) {
        super(message)
        this.name = "ReplicationPendingError"
    }
}

const editableFields = new Set<string>(EDITABLE_DICTIONARY_FIELDS)
const dictionaryFields = new Set<string>(DICTIONARY_FIELDS)
const postgresSelectFields = DICTIONARY_FIELDS.map((field) => `"${field}"`).join(", ")

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
}

function normalizeExampleValue(value: unknown, dataType: string | null): DictionaryScalar {
    if (value === null || value === undefined) return null
    const type = (dataType ?? "").trim().toLowerCase()
    if (type === "date" || value instanceof Date) {
        const date = value instanceof Date ? value : new Date(String(value))
        if (Number.isNaN(date.getTime())) throw new Error("Example_Value contains an invalid date")
        return date.toISOString().slice(0, 10)
    }
    if (type === "integer" || type === "decimal") {
        const number = typeof value === "number" ? value : Number(value)
        if (!Number.isFinite(number)) throw new Error("Example_Value contains a non-finite number")
        if (type === "integer" && !Number.isInteger(number)) {
            throw new Error("Example_Value contains a non-integer value for Data_Type Integer")
        }
        return number
    }
    if (typeof value === "string") return value
    if (typeof value === "number" && Number.isFinite(value)) return value
    throw new Error("Example_Value must be a string, number, date, or null")
}

function textOrNull(value: unknown, field: string): string | null {
    if (value === null || value === undefined) return null
    if (typeof value !== "string") throw new Error(`${field} must be a string or null`)
    return value
}

function toDictionaryRecord(source: Record<string, unknown>): DictionaryRecord {
    const columnName = source.Column_Name
    if (typeof columnName !== "string" || !columnName) {
        throw new Error("A dictionary record is missing Column_Name")
    }
    const dataType = textOrNull(source.Data_Type, "Data_Type")
    return {
        Column_Name: columnName,
        Description: textOrNull(source.Description, "Description"),
        Data_Type: dataType,
        Example_Value: normalizeExampleValue(source.Example_Value, dataType),
        Business_Meaning: textOrNull(source.Business_Meaning, "Business_Meaning"),
    }
}

function fromMongoDocument(source: Record<string, unknown>): SourceRecord {
    return {
        record: toDictionaryRecord(source),
        version: Number(source.__v ?? 0),
        mongoId: String(source._id),
    }
}

function fromPostgresRow(source: Record<string, unknown>): SourceRecord {
    const record = toDictionaryRecord(source)
    const snapshot = Object.fromEntries(
        DICTIONARY_FIELDS.map((field) => [field, source[field] ?? null]),
    )
    return {
        record,
        version: hashPostgresSnapshot(snapshot),
        postgresSnapshot: snapshot,
    }
}

function hashPostgresSnapshot(snapshot: Record<string, unknown>): string {
    const values = DICTIONARY_FIELDS.map((field) => snapshot[field] ?? null)
    return createHash("sha256").update(JSON.stringify(values)).digest("hex")
}

function mongoSearchFilter(search: string): Record<string, unknown> {
    if (!search) return {}
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    return {
        $expr: {
            $or: DICTIONARY_FIELDS.map((field) => ({
                $regexMatch: {
                    input: { $convert: { input: `$${field}`, to: "string", onError: "", onNull: "" } },
                    regex: escaped,
                    options: "i",
                },
            })),
        },
    }
}

async function findMongoRecords(search: string): Promise<SourceRecord[]> {
    const documents = await DataFile.find(mongoSearchFilter(search))
        .sort({ Column_Name: 1 })
        .lean()
        .exec()
    return documents.map((document) => fromMongoDocument(document as unknown as Record<string, unknown>))
}

async function findMongoRecordsByNames(columnNames: string[]): Promise<SourceRecord[]> {
    if (!columnNames.length) return []
    const documents = await DataFile.find({ Column_Name: { $in: columnNames } })
        .sort({ Column_Name: 1 })
        .lean()
        .exec()
    return documents.map((document) => fromMongoDocument(document as unknown as Record<string, unknown>))
}

function postgresSearchClause(search: string): { where: string; values: unknown[] } {
    if (!search) return { where: `WHERE "Column_Name" IS NOT NULL`, values: [] }
    const searchableFields = DICTIONARY_FIELDS.map((field) => (
        `COALESCE("${field}", '') ILIKE $1`
    ))
    return {
        where: `WHERE "Column_Name" IS NOT NULL AND (${searchableFields.join(" OR ")})`,
        values: [`%${search}%`],
    }
}

async function findPostgresRecords(
    client: Pool | PoolClient,
    search: string,
): Promise<SourceRecord[]> {
    const { where, values } = postgresSearchClause(search)
    const result = await client.query(
        `SELECT ${postgresSelectFields}
         FROM public.datafiles ${where}
         ORDER BY "Column_Name"`,
        values,
    )
    return result.rows.map((row: Record<string, unknown>) => fromPostgresRow(row))
}

async function findPostgresRecordsByNames(
    client: Pool | PoolClient,
    columnNames: string[],
): Promise<SourceRecord[]> {
    if (!columnNames.length) return []
    const result = await client.query(
        `SELECT ${postgresSelectFields}
         FROM public.datafiles
         WHERE "Column_Name" = ANY($1::text[])
         ORDER BY "Column_Name"`,
        [columnNames],
    )
    return result.rows.map((row: Record<string, unknown>) => fromPostgresRow(row))
}

function valuesEqual(left: unknown, right: unknown): boolean {
    return JSON.stringify(left) === JSON.stringify(right)
}

function indexRecords(records: SourceRecord[], database: string): Map<string, SourceRecord> {
    const indexed = new Map<string, SourceRecord>()
    for (const entry of records) {
        const key = entry.record.Column_Name
        if (indexed.has(key)) {
            throw new Error(`Duplicate Column_Name "${key}" found in ${database}`)
        }
        indexed.set(key, entry)
    }
    return indexed
}

async function findReplicationStatuses(
    client: Pool | PoolClient,
): Promise<Map<string, { status: "pending" | "conflict"; operationId: string; lastError: string | null }>> {
    const result = await client.query(
        `SELECT DISTINCT ON (column_name) column_name, operation_id, status, last_error
         FROM dictionary_replication_operations
         WHERE status IN ('pending', 'conflict')
         ORDER BY column_name, created_at DESC`,
    )
    return new Map(result.rows.map((row: Record<string, unknown>) => [
        String(row.column_name),
        {
            status: row.status as "pending" | "conflict",
            operationId: String(row.operation_id),
            lastError: row.last_error === null ? null : String(row.last_error),
        },
    ]))
}

export async function findDictionaryRows(
    pool: Pool,
    database: DatabaseSelection,
    search: string,
): Promise<Record<string, unknown>[]> {
    let mongoRows: SourceRecord[]
    let postgresRows: SourceRecord[]
    if (database === "all") {
        const [mongoMatches, postgresMatches] = await Promise.all([
            findMongoRecords(search),
            findPostgresRecords(pool, search),
        ])
        const columnNames = [...new Set([
            ...mongoMatches.map((entry) => entry.record.Column_Name),
            ...postgresMatches.map((entry) => entry.record.Column_Name),
        ])]
        const [allMongoRows, allPostgresRows] = await Promise.all([
            findMongoRecordsByNames(columnNames),
            findPostgresRecordsByNames(pool, columnNames),
        ])
        mongoRows = allMongoRows
        postgresRows = allPostgresRows
    } else if (database === "mongo") {
        mongoRows = await findMongoRecords(search)
        postgresRows = await findPostgresRecordsByNames(
            pool,
            mongoRows.map((entry) => entry.record.Column_Name),
        )
    } else {
        postgresRows = await findPostgresRecords(pool, search)
        mongoRows = await findMongoRecordsByNames(
            postgresRows.map((entry) => entry.record.Column_Name),
        )
    }

    const mongoByName = indexRecords(mongoRows, "MongoDB")
    const postgresByName = indexRecords(postgresRows, "PostgreSQL")
    const columnNames = new Set([...mongoByName.keys(), ...postgresByName.keys()])
    const replicationStatuses = await findReplicationStatuses(pool)
    const rows: Record<string, unknown>[] = []

    for (const columnName of columnNames) {
        const mongo = mongoByName.get(columnName)
        const postgres = postgresByName.get(columnName)
        const conflicts: Record<string, { mongo: unknown; postgres: unknown }> = {}
        if (mongo && postgres) {
            for (const field of EDITABLE_DICTIONARY_FIELDS) {
                if (!valuesEqual(mongo.record[field], postgres.record[field])) {
                    conflicts[field] = {
                        mongo: mongo.record[field],
                        postgres: postgres.record[field],
                    }
                }
            }
        }

        const source: SourceName = mongo && postgres
            ? "Both"
            : mongo
                ? "MongoDB"
                : "PostgreSQL"
        const replication = replicationStatuses.get(columnName)
        const dataStatus = replication
            ? replication.status === "pending" ? "Replication pending" : "Replication conflict"
            : Object.keys(conflicts).length
                ? "Data conflict"
                : source === "Both"
                    ? "Synchronized"
                    : `${source} only`
        const displayedRecord = database === "mongo"
            ? mongo?.record
            : database === "postgres"
                ? postgres?.record
                : mongo?.record ?? postgres?.record

        rows.push({
            ...displayedRecord,
            source,
            dataStatus,
            conflicts,
            replication: replication ?? null,
            versions: {
                ...(mongo ? { mongo: mongo.version } : {}),
                ...(postgres ? { postgres: postgres.version } : {}),
            },
            ...(mongo?.mongoId ? { _mongoId: mongo.mongoId } : {}),
        })
    }
    return rows.sort((left, right) => (
        String(left.Column_Name).localeCompare(String(right.Column_Name))
    ))
}

function validateDataType(value: unknown, field: string): string | null {
    if (value === null) return null
    if (typeof value !== "string") throw new TypeError(`${field} must be a string or null`)
    return value
}

export function validateDictionaryInput(input: unknown): UpdateValues {
    if (!isRecord(input)) throw new TypeError("values must be an object")
    if (Object.prototype.hasOwnProperty.call(input, "Column_Name")) {
        throw new TypeError("Column_Name cannot be changed")
    }
    if (Object.keys(input).length === 0) {
        throw new TypeError("At least one dictionary field must be provided")
    }

    const values: UpdateValues = {}
    for (const [field, value] of Object.entries(input)) {
        if (!dictionaryFields.has(field)) throw new TypeError(`Unknown dictionary field: ${field}`)
        if (!editableFields.has(field)) throw new TypeError(`${field} cannot be changed`)
        if (field === "Example_Value") {
            if (value !== null && typeof value !== "string" && typeof value !== "number") {
                throw new TypeError("Example_Value must be a string, number, or null")
            }
            if (typeof value === "number" && !Number.isFinite(value)) {
                throw new TypeError("Example_Value must be a finite number")
            }
            values.Example_Value = value as DictionaryScalar
        } else if (field === "Data_Type") {
            values.Data_Type = validateDataType(value, field)
        } else if (field === "Description") {
            if (value !== null && typeof value !== "string") {
                throw new TypeError(`${field} must be a string or null`)
            }
            values.Description = value as string | null
        } else if (field === "Business_Meaning") {
            if (value !== null && typeof value !== "string") {
                throw new TypeError(`${field} must be a string or null`)
            }
            values.Business_Meaning = value as string | null
        } else {
            throw new TypeError(`Unknown dictionary field: ${field}`)
        }
    }
    return values
}

export function validateVersionSnapshot(input: unknown): VersionSnapshot {
    if (!isRecord(input)) throw new TypeError("versions must be an object")
    const versions: VersionSnapshot = {}
    for (const [database, value] of Object.entries(input)) {
        if (database !== "mongo" && database !== "postgres") {
            throw new TypeError(`Unknown database version: ${database}`)
        }
        if (database === "mongo") {
            if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
                throw new TypeError("mongo version must be a non-negative integer")
            }
            versions.mongo = value
        } else {
            if (typeof value !== "string" || !/^[0-9a-f]{64}$/i.test(value)) {
                throw new TypeError("postgres version must be a SHA-256 record token")
            }
            versions.postgres = value
        }
    }
    return versions
}

export function validateOperationId(value: unknown): string {
    if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
        throw new TypeError("operationId must be a UUID")
    }
    return value
}

export function validateDatabaseSelection(value: unknown): DatabaseSelection {
    if (value === undefined || value === "all") return "all"
    if (value === "mongo" || value === "postgres") return value
    throw new TypeError("database must be all, mongo, or postgres")
}

function stableObject(value: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
}

function canonicalExampleValue(
    value: DictionaryScalar,
    dataType: string | null,
): { value: DictionaryScalar; kind: ExampleValueKind } {
    if (value === null) return { value: null, kind: "null" }
    const type = (dataType ?? "").trim().toLowerCase()
    if (type === "date") {
        if (typeof value !== "string") throw new TypeError("Example_Value must be a date string for Data_Type Date")
        const date = new Date(value)
        if (Number.isNaN(date.getTime())) throw new TypeError("Example_Value must be a valid date")
        return { value: date.toISOString().slice(0, 10), kind: "date" }
    }
    if (type === "integer" || type === "decimal") {
        const number = typeof value === "number" ? value : Number(value)
        if (!Number.isFinite(number)) throw new TypeError(`Example_Value must be a valid ${type}`)
        if (type === "integer" && !Number.isInteger(number)) {
            throw new TypeError("Example_Value must be an integer")
        }
        return { value: number, kind: "number" }
    }
    if (typeof value === "number") return { value, kind: "number" }
    return { value, kind: "string" }
}

function hashRequest(
    columnName: string,
    values: UpdateValues,
    versions: VersionSnapshot,
    targetMongo: boolean,
    targetPostgres: boolean,
    exampleValueKind: ExampleValueKind,
): string {
    const request = {
        columnName,
        values: stableObject(values as Record<string, unknown>),
        versions: stableObject(versions as Record<string, unknown>),
        targetMongo,
        targetPostgres,
        exampleValueKind,
    }
    return createHash("sha256").update(JSON.stringify(request)).digest("hex")
}

function operationPayloadForMongo(operation: ReplicationOperation): Record<string, unknown> {
    const payload: Record<string, unknown> = { ...operation.payload }
    if (Object.prototype.hasOwnProperty.call(payload, "Example_Value")) {
        const value = payload.Example_Value
        if (operation.example_value_kind === "date" && typeof value === "string") {
            payload.Example_Value = new Date(value)
        }
    }
    return payload
}

function isPayloadApplied(record: DictionaryRecord, operation: ReplicationOperation): boolean {
    return Object.entries(operation.payload).every(([field, value]) => (
        valuesEqual(record[field as EditableDictionaryField], value)
    ))
}

async function readOperation(client: PoolClient, operationId: string): Promise<ReplicationOperation | null> {
    const result = await client.query(
        `SELECT operation_id, column_name, request_hash, payload, example_value_kind,
                expected_mongo_version, expected_postgres_snapshot, target_mongo, target_postgres,
                mongo_done, postgres_done, status, attempt_count, last_error
         FROM dictionary_replication_operations
         WHERE operation_id = $1`,
        [operationId],
    )
    return (result.rows[0] as ReplicationOperation | undefined) ?? null
}

async function markOperationTargetDone(
    client: PoolClient,
    operationId: string,
    target: "mongo_done" | "postgres_done",
): Promise<void> {
    await client.query(
        `UPDATE dictionary_replication_operations
         SET ${target} = true, updated_at = now()
         WHERE operation_id = $1`,
        [operationId],
    )
}

async function applyMongoUpdate(
    client: PoolClient,
    operation: ReplicationOperation,
): Promise<void> {
    const expectedVersion = operation.expected_mongo_version
    if (expectedVersion === null) {
        throw new DictionaryConflictError("MongoDB was not present when this operation was created")
    }
    const versionFilter = expectedVersion === 0
        ? { $or: [{ __v: 0 }, { __v: { $exists: false } }] }
        : { __v: expectedVersion }
    const updated = await DataFile.findOneAndUpdate(
        { Column_Name: operation.column_name, ...versionFilter },
        { $set: operationPayloadForMongo(operation), $inc: { __v: 1 } },
        { returnDocument: "after", runValidators: true },
    ).lean().exec()

    if (!updated) {
        const current = await DataFile.findOne({ Column_Name: operation.column_name }).lean().exec()
        if (!current) {
            throw new DictionaryConflictError("The MongoDB dictionary record no longer exists")
        }
        const source = current as unknown as Record<string, unknown>
        const actualVersion = Number(source.__v ?? 0)
        const record = toDictionaryRecord(source)
        if (actualVersion === expectedVersion + 1 && isPayloadApplied(record, operation)) {
            await markOperationTargetDone(client, operation.operation_id, "mongo_done")
            return
        }
        throw new DictionaryConflictError("The MongoDB record changed during replication")
    }
    await markOperationTargetDone(client, operation.operation_id, "mongo_done")
}

async function applyPostgresUpdate(
    client: PoolClient,
    operation: ReplicationOperation,
): Promise<void> {
    const snapshot = operation.expected_postgres_snapshot
    if (snapshot === null) {
        throw new DictionaryConflictError("PostgreSQL was not present when this operation was created")
    }

    const existing = await client.query(
        `SELECT ${postgresSelectFields}
         FROM public.datafiles
         WHERE "Column_Name" = $1`,
        [operation.column_name],
    )
    if (existing.rowCount !== 1) {
        throw new DictionaryConflictError(
            existing.rowCount === 0
                ? "The PostgreSQL dictionary record no longer exists"
                : "PostgreSQL contains duplicate rows for this Column_Name",
        )
    }

    const currentRow = existing.rows[0] as Record<string, unknown>
    if (postgresSnapshotMatches(currentRow, snapshot, {})) {
        if (postgresSnapshotMatches(currentRow, snapshot, operation.payload)) {
            await markOperationTargetDone(client, operation.operation_id, "postgres_done")
            return
        }
    } else if (postgresSnapshotMatches(currentRow, snapshot, operation.payload)) {
        await markOperationTargetDone(client, operation.operation_id, "postgres_done")
        return
    } else {
        throw new DictionaryConflictError("The PostgreSQL record changed during replication")
    }

    const entries = Object.entries(operation.payload)
    const parameters: unknown[] = [operation.column_name]
    const assignments = entries.map(([field, value]) => {
        const parameter = field === "Example_Value" && value !== null ? String(value) : value
        parameters.push(parameter)
        return `"${field}" = $${parameters.length}`
    })
    const snapshotConditions = DICTIONARY_FIELDS
        .filter((field) => field !== "Column_Name")
        .map((field) => {
            parameters.push(snapshot[field] ?? null)
            return `"${field}" IS NOT DISTINCT FROM $${parameters.length}`
        })
    const result = await client.query(
        `UPDATE public.datafiles
         SET ${assignments.join(", ")}
         WHERE "Column_Name" = $1 AND ${snapshotConditions.join(" AND ")}
         RETURNING "Column_Name"`,
        parameters,
    )
    if (result.rowCount === 1) {
        await markOperationTargetDone(client, operation.operation_id, "postgres_done")
        return
    }

    const current = await client.query(
        `SELECT ${postgresSelectFields}
         FROM public.datafiles
         WHERE "Column_Name" = $1`,
        [operation.column_name],
    )
    if (
        current.rowCount === 1
        && postgresSnapshotMatches(
            current.rows[0] as Record<string, unknown>,
            snapshot,
            operation.payload,
        )
    ) {
        await markOperationTargetDone(client, operation.operation_id, "postgres_done")
        return
    }
    throw new DictionaryConflictError("The PostgreSQL record changed during replication")
}

function postgresSnapshotMatches(
    row: Record<string, unknown>,
    snapshot: Record<string, unknown>,
    payload: UpdateValues,
): boolean {
    return DICTIONARY_FIELDS.every((field) => {
        const hasUpdate = field !== "Column_Name"
            && Object.prototype.hasOwnProperty.call(payload, field)
        const updateValue = hasUpdate ? payload[field as EditableDictionaryField] : undefined
        const expected = hasUpdate
            ? field === "Example_Value" && updateValue !== null
                ? String(updateValue)
                : updateValue
            : snapshot[field] ?? null
        return (row[field] ?? null) === expected
    })
}

async function executeOperation(
    client: PoolClient,
    operation: ReplicationOperation,
): Promise<{ operationId: string; status: "complete" | "pending" }> {
    if (operation.status === "complete") {
        return { operationId: operation.operation_id, status: "complete" }
    }
    if (operation.status === "conflict") {
        throw new DictionaryConflictError(operation.last_error ?? "Replication stopped because of a conflict")
    }

    await client.query(
        `UPDATE dictionary_replication_operations
         SET attempt_count = attempt_count + 1, updated_at = now()
         WHERE operation_id = $1`,
        [operation.operation_id],
    )
    try {
        if (operation.target_mongo && !operation.mongo_done) {
            await applyMongoUpdate(client, operation)
        }
        if (operation.target_postgres && !operation.postgres_done) {
            await applyPostgresUpdate(client, operation)
        }
        await client.query(
            `UPDATE dictionary_replication_operations
             SET status = 'complete', last_error = NULL, updated_at = now()
             WHERE operation_id = $1`,
            [operation.operation_id],
        )
        await client.query(
            `UPDATE dictionary_replication_operations
             SET status = 'resolved',
                 last_error = 'Superseded by a later successful update',
                 updated_at = now()
             WHERE column_name = $1
               AND operation_id <> $2
               AND status = 'conflict'`,
            [operation.column_name, operation.operation_id],
        )
        return { operationId: operation.operation_id, status: "complete" }
    } catch (error) {
        const conflict = error instanceof DictionaryConflictError
        const message = error instanceof Error ? error.message : "Replication failed"
        await client.query(
            `UPDATE dictionary_replication_operations
             SET status = $2, last_error = $3, updated_at = now()
             WHERE operation_id = $1`,
            [operation.operation_id, conflict ? "conflict" : "pending", message],
        )
        if (conflict) throw error
        throw new ReplicationPendingError(operation.operation_id, message)
    }
}

async function withColumnLock<T>(
    client: PoolClient,
    columnName: string,
    callback: () => Promise<T>,
): Promise<T> {
    await client.query("SELECT pg_advisory_lock(hashtext($1))", [columnName])
    try {
        return await callback()
    } finally {
        try {
            await client.query("SELECT pg_advisory_unlock(hashtext($1))", [columnName])
        } catch (error) {
            console.error("Failed to release dictionary replication lock:", error)
        }
    }
}

function assertVersionSnapshot(
    database: "mongo" | "postgres",
    expected: number | string | undefined,
    actual: number | string | null,
): void {
    if (actual === null && expected === undefined) return
    if (actual !== null && expected === actual) return
    const label = database === "mongo" ? "MongoDB" : "PostgreSQL"
    throw new DictionaryConflictError(`${label} record changed or is no longer available. Refresh and retry.`)
}

function canonicalizeUpdate(
    values: UpdateValues,
    dataType: string | null,
): { payload: UpdateValues; exampleValueKind: ExampleValueKind } {
    const payload = { ...values }
    let exampleValueKind: ExampleValueKind = null
    if (Object.prototype.hasOwnProperty.call(payload, "Example_Value")) {
        const normalized = canonicalExampleValue(payload.Example_Value ?? null, dataType)
        payload.Example_Value = normalized.value
        exampleValueKind = normalized.kind
    }
    return { payload, exampleValueKind }
}

export async function updateDictionaryRecord(
    pool: Pool,
    columnName: string,
    values: UpdateValues,
    versions: VersionSnapshot,
    operationId: string,
): Promise<{ operationId: string; status: "complete" | "pending" }> {
    const client = await pool.connect()
    try {
        return await withColumnLock(client, columnName, async () => {
            const existingOperation = await readOperation(client, operationId)
            if (existingOperation) {
                const existingHash = hashRequest(
                    columnName,
                    values,
                    versions,
                    existingOperation.target_mongo,
                    existingOperation.target_postgres,
                    null,
                )
                if (existingOperation.request_hash !== existingHash) {
                    throw new DictionaryConflictError("operationId was already used for a different update")
                }
                const currentOperation = await readOperation(client, operationId)
                if (!currentOperation) throw new Error("Replication operation disappeared")
                return executeOperation(client, currentOperation)
            }

            const pendingResult = await client.query(
                `SELECT operation_id
                 FROM dictionary_replication_operations
                 WHERE column_name = $1 AND status = 'pending'
                 LIMIT 1`,
                [columnName],
            )
            if (pendingResult.rowCount) {
                const pendingOperation = await readOperation(
                    client,
                    String(pendingResult.rows[0].operation_id),
                )
                if (!pendingOperation) throw new Error("Pending replication operation disappeared")
                await executeOperation(client, pendingOperation)
                throw new DictionaryConflictError("A prior replication completed. Refresh the record before editing again.")
            }

            const mongoDocument = await DataFile.findOne({ Column_Name: columnName }).lean().exec()
            const postgresResult = await client.query(
                `SELECT ${postgresSelectFields}
                 FROM public.datafiles WHERE "Column_Name" = $1`,
                [columnName],
            )
            if ((postgresResult.rowCount ?? 0) > 1) {
                throw new DictionaryConflictError("PostgreSQL contains duplicate rows for this Column_Name")
            }
            const postgresRow = postgresResult.rows[0] as Record<string, unknown> | undefined
            if (!mongoDocument && !postgresRow) {
                throw Object.assign(new Error("Column_Name was not found in either database"), { status: 404 })
            }
            const mongoSource = mongoDocument
                ? fromMongoDocument(mongoDocument as unknown as Record<string, unknown>)
                : null
            const postgresSource = postgresRow ? fromPostgresRow(postgresRow) : null
            const mongoVersion = mongoSource?.version ?? null
            const postgresVersion = postgresSource?.version ?? null
            assertVersionSnapshot("mongo", versions.mongo, mongoVersion)
            assertVersionSnapshot("postgres", versions.postgres, postgresVersion)

            const currentDataType = values.Data_Type !== undefined
                ? values.Data_Type
                : mongoSource?.record.Data_Type ?? postgresSource?.record.Data_Type ?? null
            const { payload, exampleValueKind } = canonicalizeUpdate(values, currentDataType)
            const targetMongo = mongoSource !== null
            const targetPostgres = postgresSource !== null
            const postgresSnapshot = postgresSource?.postgresSnapshot ?? null
            const requestHash = hashRequest(
                columnName,
                values,
                versions,
                targetMongo,
                targetPostgres,
                null,
            )

            await client.query(
                `INSERT INTO dictionary_replication_operations (
                    operation_id, column_name, request_hash, payload, example_value_kind,
                    expected_mongo_version, expected_postgres_snapshot,
                    target_mongo, target_postgres
                 ) VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7::jsonb, $8, $9)`,
                [
                    operationId,
                    columnName,
                    requestHash,
                    JSON.stringify(payload),
                    exampleValueKind,
                    mongoVersion,
                    postgresSnapshot ? JSON.stringify(postgresSnapshot) : null,
                    targetMongo,
                    targetPostgres,
                ],
            )
            const operation = await readOperation(client, operationId)
            if (!operation) throw new Error("Failed to persist dictionary replication operation")
            return executeOperation(client, operation)
        })
    } finally {
        client.release()
    }
}

export async function retryReplicationOperation(
    pool: Pool,
    operationId: string,
): Promise<{ operationId: string; status: "complete" | "pending" }> {
    const client = await pool.connect()
    try {
        const initialOperation = await readOperation(client, operationId)
        if (!initialOperation) {
            throw Object.assign(new Error("Replication operation was not found"), { status: 404 })
        }
        return await withColumnLock(client, initialOperation.column_name, async () => {
            const operation = await readOperation(client, operationId)
            if (!operation) throw Object.assign(new Error("Replication operation was not found"), { status: 404 })
            return executeOperation(client, operation)
        })
    } finally {
        client.release()
    }
}

export async function retryPendingReplicationOperations(pool: Pool): Promise<void> {
    const result = await pool.query(
        `SELECT operation_id
         FROM dictionary_replication_operations
         WHERE status = 'pending'
         ORDER BY created_at
         LIMIT 25`,
    )
    for (const row of result.rows as Array<{ operation_id: string }>) {
        try {
            await retryReplicationOperation(pool, row.operation_id)
        } catch (error) {
            console.error(`Retrying dictionary operation ${row.operation_id} failed:`, error)
        }
    }
}

export async function listReplicationOperations(pool: Pool): Promise<Record<string, unknown>[]> {
    const result = await pool.query(
        `SELECT operation_id AS "operationId", column_name AS "Column_Name",
                status, attempt_count AS "attemptCount", last_error AS "lastError",
                created_at AS "createdAt", updated_at AS "updatedAt"
         FROM dictionary_replication_operations
         WHERE status IN ('pending', 'conflict')
         ORDER BY updated_at DESC
         LIMIT 100`,
    )
    return result.rows
}
