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
  TablePagination,
  TextField,
} from '@mui/material';
import type { SelectChangeEvent } from '@mui/material/Select';
import type { GridSortModel } from '@mui/x-data-grid';
import DictionaryDataGrid from './DictionaryDataGrid';
import {
  editableTransactionFields,
  transactionFields,
  type TransactionField,
  type TransactionFormValues,
  type TransactionGridRow,
} from './transactionData';

type DatabaseSelection = 'all' | 'mongo' | 'postgres';

interface SearchResponse {
  rows: TransactionGridRow[];
  total: number;
  page: number;
  pageSize: number;
  error?: string;
}

interface ApiResponse {
  error?: string;
  status?: string;
}

function emptyForm(): TransactionFormValues {
  const values = {} as TransactionFormValues;
  for (const field of transactionFields) values[field.field] = '';
  return values;
}

function valueForForm(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

function rowToForm(row: TransactionGridRow): TransactionFormValues {
  const values = {} as TransactionFormValues;
  for (const field of transactionFields) {
    values[field.field] = valueForForm(row[field.field]);
  }
  return values;
}

function fieldInputType(
  field: TransactionField,
  value: string,
): 'date' | 'time' | 'number' | 'text' {
  const definition = transactionFields.find((entry) => entry.field === field);
  if (!definition) return 'text';
  if (definition.type === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(value) || !value ? 'date' : 'text';
  if (definition.type === 'time') return /^\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?$/.test(value) || !value ? 'time' : 'text';
  if (definition.type === 'integer' || definition.type === 'decimal') {
    return value === '' || Number.isFinite(Number(value)) ? 'number' : 'text';
  }
  return 'text';
}

function changedValues(
  form: TransactionFormValues,
  row: TransactionGridRow,
): Record<string, string | number | null> {
  const values: Record<string, string | number | null> = {};
  for (const field of editableTransactionFields) {
    const raw = form[field.field].trim();
    const original = valueForForm(row[field.field]);
    if (raw === original || (!raw && !original)) continue;
    if (!raw) {
      values[field.field] = field.type === 'text' ? '' : null;
    } else if (field.type === 'integer' || field.type === 'decimal') {
      const number = Number(raw);
      if (!Number.isFinite(number)) throw new Error(`${field.field} must be a valid number.`);
      if (field.type === 'integer' && !Number.isInteger(number)) {
        throw new Error(`${field.field} must be an integer.`);
      }
      values[field.field] = number;
    } else {
      values[field.field] = raw;
    }
  }
  return values;
}

function conflictSummary(row: TransactionGridRow): string {
  return Object.entries(row.conflicts)
    .map(([field, values]) => (
      `${field}: MongoDB=${String(values.mongo ?? '(empty)')}, PostgreSQL=${String(values.postgres ?? '(empty)')}`
    ))
    .join('; ');
}

function DataBaseSelector() {
  const [database, setDatabase] = useState<DatabaseSelection>('all');
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState<TransactionGridRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [sortModel, setSortModel] = useState<GridSortModel>([
    { field: 'Order_Year', sort: 'desc' },
  ]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');
  const [notice, setNotice] = useState('');
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [editingRow, setEditingRow] = useState<TransactionGridRow | null>(null);
  const [editValues, setEditValues] = useState<TransactionFormValues>(emptyForm);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(async () => {
      setLoading(true);
      const query = new URLSearchParams({
        database,
        search: search.trim(),
        page: String(page),
        pageSize: String(pageSize),
      });
      try {
        const response = await fetch(`/api/transactions?${query}`, { signal: controller.signal });
        const result = await response.json() as SearchResponse;
        if (!response.ok) throw new Error(result.error ?? 'Unable to search sales transactions.');
        setRows(result.rows);
        setTotal(result.total);
        setErrorMessage('');
      } catch (error: unknown) {
        if (controller.signal.aborted) return;
        setErrorMessage(error instanceof Error ? error.message : 'Unable to load sales transactions.');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 250);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [database, search, page, pageSize, refreshVersion]);

  function handleDatabaseChange(event: SelectChangeEvent<DatabaseSelection>) {
    setDatabase(event.target.value as DatabaseSelection);
    setPage(0);
    setSortModel([{ field: 'Order_Year', sort: 'desc' }]);
  }

  function handleEdit(row: TransactionGridRow) {
    setEditingRow(row);
    setEditValues(rowToForm(row));
    setErrorMessage('');
    setNotice('');
  }

  function closeEditor() {
    setEditingRow(null);
  }

  async function handleSave() {
    if (!editingRow) return;
    let values: Record<string, string | number | null>;
    try {
      values = changedValues(editValues, editingRow);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Invalid transaction value.');
      return;
    }
    if (Object.keys(values).length === 0) {
      setErrorMessage('No transaction fields have changed.');
      return;
    }

    try {
      const response = await fetch(`/api/transactions/${encodeURIComponent(editingRow._rowId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rowId: editingRow._rowId,
          mongoId: editingRow._mongoId,
          postgresCtid: editingRow._postgresCtid,
          versions: editingRow.versions,
          values,
        }),
      });
      const result = await response.json() as ApiResponse;
      if (!response.ok) {
        if (response.status === 409 || response.status === 503) closeEditor();
        setRefreshVersion((version) => version + 1);
        throw new Error(result.error ?? 'Unable to update this transaction.');
      }
      setNotice(editingRow.source === 'Both'
        ? 'The transaction was updated in both databases.'
        : `The transaction was updated in ${editingRow.source}.`);
      setErrorMessage('');
      closeEditor();
      setRefreshVersion((version) => version + 1);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to update this transaction.');
    }
  }

  function handlePageChange(nextPage: number) {
    setPage(nextPage);
  }

  function handlePageSizeChange(nextPageSize: number) {
    setPageSize(nextPageSize);
    setPage(0);
  }

  function handleSortModelChange(model: GridSortModel) {
    setSortModel(model);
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
          label="Search transactions"
          placeholder="Search any field"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setPage(0);
          }}
          sx={{ flex: 1, minWidth: { xs: '100%', sm: 260 } }}
        />
      </Paper>

      {notice && <Alert severity="success" onClose={() => setNotice('')}>{notice}</Alert>}
      {errorMessage && <Alert severity="error">{errorMessage}</Alert>}
      {!loading && rows.length === 0 && !errorMessage && (
        <Alert severity="info">
          {search.trim()
            ? 'No transactions match this search.'
            : 'No transactions are available in this database selection.'}
        </Alert>
      )}

      <Paper className="dictionary-grid-paper" elevation={1}>
        <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
          <Box sx={{ flex: 1, minHeight: 0 }}>
            {loading && rows.length === 0 ? (
              <Box className="dictionary-loading"><CircularProgress size={28} /></Box>
            ) : (
              <DictionaryDataGrid
                rows={rows}
                sortModel={sortModel}
                onSortModelChange={handleSortModelChange}
                onEdit={handleEdit}
                showAllDatabaseStatuses={database === 'all'}
              />
            )}
          </Box>
          <TablePagination
            component="div"
            count={total}
            page={page}
            onPageChange={(_event, nextPage) => handlePageChange(nextPage)}
            rowsPerPage={pageSize}
            onRowsPerPageChange={(event) => handlePageSizeChange(Number(event.target.value))}
            rowsPerPageOptions={[10, 25, 50, 100]}
          />
        </Box>
      </Paper>

      <Dialog open={Boolean(editingRow)} onClose={closeEditor} fullWidth maxWidth="lg">
        <DialogTitle>Edit transaction: {editingRow?.Transaction_ID}</DialogTitle>
        <DialogContent dividers>
          {errorMessage && <Alert severity="error" sx={{ mb: 2 }}>{errorMessage}</Alert>}
          {editingRow && (
            <Alert severity="info" sx={{ mb: 2 }}>
              {editingRow.source === 'Both'
                ? 'This matching transaction exists in both databases; the edit will update both copies.'
                : `This transaction exists only in ${editingRow.source}; the edit will update that database.`}
            </Alert>
          )}
          {editingRow && Object.keys(editingRow.conflicts).length > 0 && (
            <Alert severity="warning" sx={{ mb: 2 }}>
              The database copies differ. Editing updates the selected fields only.
              {' '}{conflictSummary(editingRow)}
            </Alert>
          )}
          <Box className="dictionary-edit-fields">
            {transactionFields.map((field) => {
              const value = editingRow ? editValues[field.field] : '';
              const inputType = fieldInputType(field.field, value);
              return (
                <TextField
                  key={field.field}
                  label={field.field}
                  type={inputType}
                  size="small"
                  disabled={!field.editable}
                  value={value}
                  slotProps={{
                    htmlInput: {
                      step: field.type === 'integer' ? 1 : field.type === 'decimal' ? 'any' : undefined,
                    },
                  }}
                  onChange={(event) => setEditValues({
                    ...editValues,
                    [field.field]: event.target.value,
                  })}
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
