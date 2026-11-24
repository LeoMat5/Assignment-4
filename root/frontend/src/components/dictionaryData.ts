export type DictionarySource = 'MongoDB' | 'PostgreSQL' | 'Both';
export type DictionaryScalar = string | number | null;

export interface DictionaryRecord {
  Column_Name: string;
  Description: string | null;
  Data_Type: string | null;
  Example_Value: DictionaryScalar;
  Business_Meaning: string | null;
}

export type EditableDictionaryField = Exclude<keyof DictionaryRecord, 'Column_Name'>;

export interface DictionaryGridRow extends DictionaryRecord {
  source: DictionarySource;
  dataStatus: string;
  conflicts: Partial<Record<EditableDictionaryField, { mongo: unknown; postgres: unknown }>>;
  versions: { mongo?: number; postgres?: string };
  replication: {
    status: 'pending' | 'conflict';
    operationId: string;
    lastError: string | null;
  } | null;
  _mongoId?: string;
}

export type DictionaryFormValues = Record<keyof DictionaryRecord, string>;

type DictionaryField = {
  field: keyof DictionaryRecord;
  headerName: string;
  width: number;
  editable: boolean;
};

export const dictionaryFields = [
  { field: 'Column_Name', headerName: 'Column Name', width: 180, editable: false },
  { field: 'Description', headerName: 'Description', width: 240, editable: true },
  { field: 'Data_Type', headerName: 'Data Type', width: 140, editable: true },
  { field: 'Example_Value', headerName: 'Example Value', width: 180, editable: true },
  { field: 'Business_Meaning', headerName: 'Business Meaning', width: 300, editable: true },
] as const satisfies readonly DictionaryField[];

export const editableDictionaryFields = dictionaryFields.filter(
  (field): field is (typeof dictionaryFields)[number] & { editable: true } => field.editable,
);
