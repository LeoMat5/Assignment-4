import { Request, Response, Router } from "express"
import pool from "../PostgreSQL/postgres"
import {
    findDictionaryRows,
    listReplicationOperations,
    retryReplicationOperation,
    updateDictionaryRecord,
    validateDatabaseSelection,
    validateDictionaryInput,
    validateOperationId,
    validateVersionSnapshot,
    DictionaryConflictError,
    ReplicationPendingError,
} from "../services/dictionary"

const dictionaryRouter: Router = Router()

function getPathParameter(value: string | string[] | undefined): string | undefined {
    return Array.isArray(value) ? value[0] : value
}

function errorResponse(error: unknown, res: Response) {
    if (error instanceof TypeError) {
        return res.status(400).json({ error: error.message })
    }
    if (error instanceof ReplicationPendingError) {
        return res.status(503).json({
            error: "The update is saved and replication is pending. The backend will retry it.",
            operationId: error.operationId,
            status: "pending",
        })
    }
    if (error instanceof DictionaryConflictError) {
        return res.status(409).json({ error: error.message, status: "conflict" })
    }
    if (typeof error === "object" && error !== null && "status" in error && typeof error.status === "number") {
        return res.status(error.status).json({
            error: error instanceof Error ? error.message : "Request failed",
        })
    }
    console.error("Dictionary API request failed:", error)
    return res.status(500).json({ error: "Dictionary request failed" })
}

dictionaryRouter.get("/replication/pending", async (_req: Request, res: Response) => {
    try {
        return res.status(200).json({ operations: await listReplicationOperations(pool) })
    } catch (error) {
        console.error("Failed to load dictionary replication status:", error)
        return res.status(503).json({ error: "Unable to load replication status" })
    }
})

dictionaryRouter.post("/replication/:operationId/retry", async (req: Request, res: Response) => {
    try {
        const operationId = validateOperationId(getPathParameter(req.params.operationId))
        return res.status(200).json(await retryReplicationOperation(pool, operationId))
    } catch (error) {
        return errorResponse(error, res)
    }
})

dictionaryRouter.get("/", async (req: Request, res: Response) => {
    try {
        const database = validateDatabaseSelection(req.query.database)
        const search = typeof req.query.search === "string" ? req.query.search.trim() : ""
        const rows = await findDictionaryRows(pool, database, search)
        return res.status(200).json({ rows })
    } catch (error) {
        if (error instanceof TypeError) return res.status(400).json({ error: error.message })
        console.error("Failed to search dictionary records:", error)
        return res.status(503).json({ error: "Unable to search the selected database(s)" })
    }
})

dictionaryRouter.put("/:columnName", async (req: Request, res: Response) => {
    try {
        const columnName = getPathParameter(req.params.columnName)
        if (!columnName) return res.status(400).json({ error: "Column_Name is required" })
        if (typeof req.body !== "object" || req.body === null || Array.isArray(req.body)) {
            return res.status(400).json({ error: "Request body must be an object" })
        }

        const values = validateDictionaryInput(req.body.values)
        const versions = validateVersionSnapshot(req.body.versions)
        const operationId = validateOperationId(req.body.operationId)
        return res.status(200).json(
            await updateDictionaryRecord(pool, columnName, values, versions, operationId),
        )
    } catch (error) {
        return errorResponse(error, res)
    }
})

export default dictionaryRouter
