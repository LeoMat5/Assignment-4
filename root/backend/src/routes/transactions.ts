import { Request, Response, Router } from "express"
import pool from "../PostgreSQL/postgres"
import {
    findTransactions,
    TransactionConflictError,
    TransactionPartialUpdateError,
    updateTransaction,
    validateDatabaseSelection,
    validatePage,
} from "../services/transactions"

const transactionsRouter: Router = Router()

transactionsRouter.get("/", async (req: Request, res: Response) => {
    try {
        const database = validateDatabaseSelection(req.query.database)
        const search = typeof req.query.search === "string" ? req.query.search.trim() : ""
        const page = validatePage(req.query.page, 0, 1000000)
        const pageSize = validatePage(req.query.pageSize, 25, 100)
        if (pageSize === 0) throw new TypeError("pageSize must be greater than zero")
        return res.status(200).json(
            await findTransactions(pool, database, search, page, pageSize),
        )
    } catch (error) {
        if (error instanceof TypeError) return res.status(400).json({ error: error.message })
        console.error("Failed to search sales transactions:", error)
        return res.status(503).json({ error: "Unable to search the selected database(s)" })
    }
})

transactionsRouter.put("/:rowId", async (req: Request, res: Response) => {
    try {
        const rowId = Array.isArray(req.params.rowId) ? req.params.rowId[0] : req.params.rowId
        if (!rowId || req.body?.rowId !== rowId) {
            return res.status(400).json({ error: "Transaction row identifier is required" })
        }
        return res.status(200).json(await updateTransaction(pool, req.body))
    } catch (error) {
        if (error instanceof TypeError) return res.status(400).json({ error: error.message })
        if (error instanceof TransactionConflictError) {
            return res.status(409).json({ error: error.message, status: "conflict" })
        }
        if (error instanceof TransactionPartialUpdateError) {
            return res.status(503).json({ error: error.message, status: "partial" })
        }
        console.error("Failed to update sales transaction:", error)
        return res.status(500).json({ error: "Unable to update the sales transaction" })
    }
})

export default transactionsRouter
