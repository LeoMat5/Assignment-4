export const DICTIONARY_FIELDS = [
    "Column_Name",
    "Description",
    "Data_Type",
    "Example_Value",
    "Business_Meaning",
] as const

export const EDITABLE_DICTIONARY_FIELDS = [
    "Description",
    "Data_Type",
    "Example_Value",
    "Business_Meaning",
] as const

export type DictionaryField = (typeof DICTIONARY_FIELDS)[number]
export type EditableDictionaryField = (typeof EDITABLE_DICTIONARY_FIELDS)[number]
export type DictionaryScalar = string | number | null

export interface DictionaryRecord {
    Column_Name: string
    Description: string | null
    Data_Type: string | null
    Example_Value: DictionaryScalar
    Business_Meaning: string | null
}
