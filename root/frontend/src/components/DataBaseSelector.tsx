import { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  TextField,
} from '@mui/material';
import type { SelectChangeEvent } from '@mui/material/Select';
import DictionaryDataGrid from './DictionaryDataGrid';
import {
  dictionaryFields,
  editableDictionaryFields,
  type DictionaryFormValues,
  type DictionaryGridRow,
} from './dictionaryData';

type DatabaseSelection = 'all' | 'mongo' | 'postgres';

interface SearchResponse {
  rows: DictionaryGridRow[];
}

interface ApiResponse {
  error?: string;
  operationId?: string;
  status?: string;
}

interface ReplicationOperation {
  operationId: string;
  Column_Name: string;
  status: 'pending' | 'conflict';
  attemptCount: number;
  lastError: string | null;
}

interface Notice {
  message: string;
  severity: 'success' | 'warning';
}

function emptyForm(): DictionaryFormValues {
  const values = {} as DictionaryFormValues;
  for (const field of dictionaryFields) values[field.field] = '';
  return values;
}

function dateInputValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toISOString().slice(0, 10);
}

function displayExampleValue(row: DictionaryGridRow): string {
  if (row.Example_Value === null) return '';
  if ((row.Data_Type ?? '').trim().toLowerCase() === 'date') {
    return dateInputValue(row.Example_Value);
  }
  return String(row.Example_Value);
}

function rowToForm(row: DictionaryGridRow): DictionaryFormValues {
  return {
    Column_Name: row.Column_Name,
    Description: row.Description ?? '',
    Data_Type: row.Data_Type ?? '',
    Example_Value: displayExampleValue(row),
    Business_Meaning: row.Business_Meaning ?? '',
  };
}

function exampleInputType(dataType: string): 'date' | 'number' | 'text' {
  switch (dataType.trim().toLowerCase()) {
    case 'date':
      return 'date';
    case 'integer':
    case 'decimal':
      return 'number';
    default:
      return 'text';
  }
}

function valuesFromForm(form: DictionaryFormValues): Record<string, string | number | null> {
  const values: Record<string, string | number | null> = {};
  for (const field of editableDictionaryFields) {
    const rawValue = form[field.field].trim();
    if (!rawValue) {
      values[field.field] = null;
    } else if (field.field === 'Example_Value') {
      const inputType = exampleInputType(form.Data_Type);
      if (inputType === 'number') {
        const number = Number(rawValue);
        if (!Number.isFinite(number)) {
          throw new Error('Example Value must be a valid number.');
        }
        if (form.Data_Type.trim().toLowerCase() === 'integer' && !Number.isInteger(number)) {
          throw new Error('Example Value must be an integer.');
        }
        values[field.field] = number;
      } else {
        values[field.field] = rawValue;
      }
    } else {
      values[field.field] = rawValue;
    }
  }
  return values;
}

function sameValue(
  field: keyof DictionaryFormValues,
  form: DictionaryFormValues,
  row: DictionaryGridRow,
  next: string | number | null,
): boolean {
  if (field === 'Example_Value') {
    if (row.Example_Value === null && next === null) return true;
    if (exampleInputType(form.Data_Type) === 'date' && typeof next === 'string') {
      return dateInputValue(row.Example_Value) === dateInputValue(next);
    }
    if (exampleInputType(form.Data_Type) === 'number' && next !== null) {
      return Number(row.Example_Value) === next;
    }
    return row.Example_Value === next;
  }
  const current = row[field];
  return (current ?? null) === next;
}

function changedValues(
  form: DictionaryFormValues,
  row: DictionaryGridRow,
): Record<string, string | number | null> {
  const submitted = valuesFromForm(form);
  const originalForm = rowToForm(row);
  const changes: Record<string, string | number | null> = {};
  for (const field of editableDictionaryFields) {
    const next = submitted[field.field];
    const exampleTypeChanged = field.field === 'Example_Value'
      && form.Data_Type !== originalForm.Data_Type;
    if (form[field.field] === originalForm[field.field] && !exampleTypeChanged) continue;
    if (!sameValue(field.field, form, row, next)) changes[field.field] = next;
  }
  return changes;
}

function valuesToResolveConflicts(
  form: DictionaryFormValues,
  row: DictionaryGridRow,
): Record<string, string | number | null> {
  const values = changedValues(form, row);
  for (const field of Object.keys(row.conflicts) as Array<keyof typeof row.conflicts>) {
    if (values[field] === undefined) {
      values[field] = row[field] as string | number | null;
    }
  }
  return values;
}

function conflictSummary(row: DictionaryGridRow): string {
  return Object.entries(row.conflicts)
    .map(([field, values]) => (
      `${field}: MongoDB=${String(values.mongo ?? '(empty)')}, PostgreSQL=${String(values.postgres ?? '(empty)')}`
    ))
    .join('; ');
}

function DataBaseSelector() {
  const [database, setDatabase] = useState<DatabaseSelection>('all');
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState<DictionaryGridRow[]>([]);
  const [operations, setOperations] = useState<ReplicationOperation[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [editingRow, setEditingRow] = useState<DictionaryGridRow | null>(null);
  const [editValues, setEditValues] = useState<DictionaryFormValues>(emptyForm);
  const [retryingOperation, setRetryingOperation] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(async () => {
      setLoading(true);
      const query = new URLSearchParams({ database, search: search.trim() });
      try {
        const [rowsResponse, operationsResponse] = await Promise.all([
          fetch(`/api/dictionary?${query}`, { signal: controller.signal }),
          fetch('/api/dictionary/replication/pending', { signal: controller.signal }),
        ]);
        const [rowResult, operationResult] = await Promise.all([
          rowsResponse.json() as Promise<SearchResponse & ApiResponse>,
          operationsResponse.json() as Promise<{ operations: ReplicationOperation[] } & ApiResponse>,
        ]);
        if (!rowsResponse.ok) throw new Error(rowResult.error ?? 'Unable to search dictionary records.');
        if (!operationsResponse.ok) {
          throw new Error(operationResult.error ?? 'Unable to load replication status.');
        }
        setRows(rowResult.rows);
        setOperations(operationResult.operations);
        setErrorMessage('');
      } catch (error: unknown) {
        if (controller.signal.aborted) return;
        setErrorMessage(error instanceof Error ? error.message : 'Unable to load dictionary records.');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 250);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [database, search, refreshVersion]);

  function handleDatabaseChange(event: SelectChangeEvent<DatabaseSelection>) {
    setDatabase(event.target.value as DatabaseSelection);
  }

  function handleEdit(row: DictionaryGridRow) {
    setEditingRow(row);
    setEditValues(rowToForm(row));
    setErrorMessage('');
    setNotice(null);
  }

  function closeEditor() {
    setEditingRow(null);
  }

  async function handleSave() {
    if (!editingRow) return;
    let values: Record<string, string | number | null>;
    try {
      values = Object.keys(editingRow.conflicts).length
        ? valuesToResolveConflicts(editValues, editingRow)
        : changedValues(editValues, editingRow);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Invalid dictionary value.');
      return;
    }
    if (Object.keys(values).length === 0) {
      setErrorMessage('No dictionary fields have changed.');
      return;
    }
    try {
      const response = await fetch(`/api/dictionary/${encodeURIComponent(editingRow.Column_Name)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          values,
          versions: editingRow.versions,
          operationId: crypto.randomUUID(),
        }),
      });
      const result = await response.json() as ApiResponse;
      if (response.status === 503 && result.status === 'pending') {
        setNotice({
          message: `The update is waiting for replication (operation ${result.operationId}). Automatic retries are active.`,
          severity: 'warning',
        });
        closeEditor();
        setRefreshVersion((version) => version + 1);
        return;
      }
      if (!response.ok) {
        if (response.status === 409) {
          closeEditor();
          setRefreshVersion((version) => version + 1);
        }
        throw new Error(result.error ?? 'Unable to update this dictionary record.');
      }
      setNotice({
        message: editingRow.source === 'Both'
          ? 'The shared record was updated in both databases.'
          : `The record was updated in ${editingRow.source}.`,
        severity: 'success',
      });
      setErrorMessage('');
      closeEditor();
      setRefreshVersion((version) => version + 1);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to update this dictionary record.');
    }
  }

  async function retryOperation(operationId: string) {
    setRetryingOperation(operationId);
    setErrorMessage('');
    try {
      const response = await fetch(`/api/dictionary/replication/${encodeURIComponent(operationId)}/retry`, {
        method: 'POST',
      });
      const result = await response.json() as ApiResponse;
      if (response.status === 503 && result.status === 'pending') {
        setNotice({
          message: `Replication is still pending for operation ${operationId}. Automatic retries are active.`,
          severity: 'warning',
        });
        setRefreshVersion((version) => version + 1);
        return;
      }
      if (!response.ok) throw new Error(result.error ?? 'Unable to retry replication.');
      setNotice({
        message: result.status === 'complete'
          ? `Replication completed for operation ${operationId}.`
          : `Replication is still pending for operation ${operationId}.`,
        severity: result.status === 'complete' ? 'success' : 'warning',
      });
      setRefreshVersion((version) => version + 1);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to retry replication.');
      setRefreshVersion((version) => version + 1);
    } finally {
      setRetryingOperation(null);
    }
  }

  return (
    <Box className="dictionary-explorer">
      <Paper className="dictionary-toolbar" elevation={1}>
        <FormControl size="small" sx={{ minWidth: { xs: '100%', sm: 220 } }}>
          <InputLabel id="database-selection-label">Database</InputLabel>
          <Select
            labelId="database-selection-label"
            value={database}
            label="Database"
            onChange={handleDatabaseChange}
          >
            <MenuItem value="all">All databases</MenuItem>
            <MenuItem value="mongo">MongoDB</MenuItem>
            <MenuItem value="postgres">PostgreSQL</MenuItem>
          </Select>
        </FormControl>
        <TextField
          size="small"
          label="Search dictionary"
          placeholder="Search any field"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          sx={{ flex: 1, minWidth: { xs: '100%', sm: 260 } }}
        />
      </Paper>

      {notice && <Alert severity={notice.severity} onClose={() => setNotice(null)}>{notice.message}</Alert>}
      {errorMessage && <Alert severity="error">{errorMessage}</Alert>}
      {operations.map((operation) => (
        <Alert
          key={operation.operationId}
          severity={operation.status === 'pending' ? 'warning' : 'error'}
          action={operation.status === 'pending' ? (
            <Button
              color="inherit"
              size="small"
              disabled={retryingOperation === operation.operationId}
              onClick={() => void retryOperation(operation.operationId)}
            >
              {retryingOperation === operation.operationId ? 'Retrying...' : 'Retry now'}
            </Button>
          ) : undefined}
        >
          {operation.status === 'pending'
            ? `Replication for ${operation.Column_Name} is pending (${operation.attemptCount} attempts). ${operation.lastError ?? ''}`
            : `Replication conflict for ${operation.Column_Name}: ${operation.lastError ?? 'Refresh and resolve the record.'}`}
        </Alert>
      ))}
      {!loading && rows.length === 0 && !errorMessage && (
        <Alert severity="info">
          {search.trim()
            ? 'No dictionary records match this search.'
            : 'No dictionary records are available in this database selection.'}
        </Alert>
      )}

      <Paper className="dictionary-grid-paper" elevation={1}>
        {loading && rows.length === 0 ? (
          <Box className="dictionary-loading"><CircularProgress size={28} /></Box>
        ) : (
          <DictionaryDataGrid
            rows={rows}
            onEdit={handleEdit}
            showAllDatabaseStatuses={database === 'all'}
          />
        )}
      </Paper>

      <Dialog
        open={Boolean(editingRow)}
        onClose={closeEditor}
        fullWidth
        maxWidth="md"
      >
        <DialogTitle>Edit dictionary record: {editingRow?.Column_Name}</DialogTitle>
        <DialogContent dividers>
          {editingRow && (
            <Alert severity="info" sx={{ mb: 2 }}>
              {editingRow.source === 'Both'
                ? 'This shared record will be updated in both databases.'
                : `This exclusive record will be updated only in ${editingRow.source}.`}
            </Alert>
          )}
          {editingRow && Object.keys(editingRow.conflicts).length > 0 && (
            <Alert severity="warning" sx={{ mb: 2 }}>
              Values differ between databases. The form shows {database === 'postgres' ? 'PostgreSQL' : 'MongoDB'} values; saving will use those displayed values to reconcile the shared record.
              {' '}{conflictSummary(editingRow)}
            </Alert>
          )}
          <Box className="dictionary-edit-fields">
            {dictionaryFields.map((field) => {
              const inputType = field.field === 'Example_Value'
                ? exampleInputType(editValues.Data_Type)
                : 'text';
              const isNumeric = field.field === 'Example_Value' && inputType === 'number';
              return (
                <TextField
                  key={field.field}
                  label={field.headerName}
                  type={inputType}
                  size="small"
                  disabled={!field.editable}
                  value={editValues[field.field]}
                  slotProps={{
                    htmlInput: {
                      step: isNumeric && editValues.Data_Type.trim().toLowerCase() === 'integer'
                        ? 1
                        : isNumeric
                          ? 'any'
                          : undefined,
                    },
                  }}
                  onChange={(event) => setEditValues({ ...editValues, [field.field]: event.target.value })}
                />
              );
            })}
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={closeEditor}>Cancel</Button>
          <Button variant="contained" onClick={() => void handleSave()}>Save changes</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

export default DataBaseSelector;
