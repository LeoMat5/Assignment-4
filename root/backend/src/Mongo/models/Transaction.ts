import mongoose, { Schema, Types } from "mongoose"
import { TRANSACTION_FIELDS, type TransactionField } from "../../transactionData"

interface ITransaction extends Record<TransactionField, unknown> {
    _id: Types.ObjectId
}

const schemaFields: Record<string, unknown> = Object.fromEntries(
    TRANSACTION_FIELDS.map((field) => [
        field,
        field === "Transaction_ID"
            ? { type: String, required: true }
            : { type: String, default: null },
    ]),
)

const transactionSchema = new Schema<ITransaction>(schemaFields, {
    collection: "transactions",
    autoIndex: false,
    versionKey: false,
})

const Transaction = mongoose.model<ITransaction>("Transaction", transactionSchema, "transactions")

export { Transaction }
export type { ITransaction }
