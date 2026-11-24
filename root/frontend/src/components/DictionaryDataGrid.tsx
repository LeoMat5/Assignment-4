import { DataGrid, type GridColDef } from '@mui/x-data-grid';
import { Button, Tooltip } from '@mui/material';
import { dictionaryFields, type DictionaryGridRow } from './dictionaryData';

interface DictionaryDataGridProps {
  rows: DictionaryGridRow[];
  onEdit: (row: DictionaryGridRow) => void;
  showAllDatabaseStatuses: boolean;
}

function displayValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value);
}

function DictionaryDataGrid({ rows, onEdit, showAllDatabaseStatuses }: DictionaryDataGridProps) {
  const columns: GridColDef<DictionaryGridRow>[] = [
    ...dictionaryFields.map((field): GridColDef<DictionaryGridRow> => ({
      field: field.field,
      headerName: field.headerName,
      width: field.width,
      minWidth: field.width,
      sortable: true,
      editable: false,
      renderCell: field.field === 'Example_Value'
        ? (params) => displayValue(params.value)
        : undefined,
    })),
    ...(showAllDatabaseStatuses ? [{
      field: 'source',
      headerName: 'Exists in',
      width: 125,
      sortable: false,
    } satisfies GridColDef<DictionaryGridRow>, {
      field: 'dataStatus',
      headerName: 'Replication status',
      width: 190,
      sortable: false,
      renderCell: (params) => {
        const status = params.row.source !== 'Both' && !params.row.replication
          ? 'N/A'
          : params.row.dataStatus;
        const conflictDetails = Object.entries(params.row.conflicts)
          .map(([field, values]) => `${field}: MongoDB=${displayValue(values.mongo)}, PostgreSQL=${displayValue(values.postgres)}`)
          .join('\n');
        const replicationDetails = params.row.replication?.lastError;
        const tooltip = [conflictDetails, replicationDetails].filter(Boolean).join('\n');
        return (
          <div className="dictionary-status-cell">
            <Tooltip title={tooltip || status} arrow>
              <span>{status}</span>
            </Tooltip>
          </div>
        );
      },
    } satisfies GridColDef<DictionaryGridRow>] : []),
    {
      field: 'edit',
      headerName: '',
      width: 85,
      sortable: false,
      filterable: false,
      renderCell: (params) => (
        <Button
          size="small"
          disabled={params.row.replication?.status === 'pending'}
          onClick={() => onEdit(params.row)}
        >
          Edit
        </Button>
      ),
    },
  ];

  return (
    <DataGrid
      rows={rows}
      columns={columns}
      getRowId={(row) => row.Column_Name}
      initialState={{ pagination: { paginationModel: { page: 0, pageSize: 25 } } }}
      pageSizeOptions={[10, 25, 50, 100]}
      disableRowSelectionOnClick
      sx={{
        width: '100%',
        minWidth: 0,
        border: 0,
        '& .MuiDataGrid-columnHeaders': { backgroundColor: 'grey.50' },
      }}
    />
  );
}

export default DictionaryDataGrid;
