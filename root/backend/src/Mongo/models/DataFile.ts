import mongoose, { Document, Schema, Types } from "mongoose"

interface IDataFile extends Document {
    _id: Types.ObjectId
    Column_Name: string
    Description: string | null
    Data_Type: string | null
    Example_Value: unknown
    Business_Meaning: string | null
}

const dataFileSchema = new Schema<IDataFile>({
    Column_Name: { type: String, required: true, trim: true },
    Description: { type: String, default: null },
    Data_Type: { type: String, default: null },
    Example_Value: { type: Schema.Types.Mixed, default: null },
    Business_Meaning: { type: String, default: null },
}, {
    collection: "datafiles",
    versionKey: "__v",
    autoIndex: false,
})

dataFileSchema.index({ Column_Name: 1 }, { unique: true })

const DataFile = mongoose.model<IDataFile>("DataFile", dataFileSchema, "datafiles")

export { DataFile }
export type { IDataFile }
