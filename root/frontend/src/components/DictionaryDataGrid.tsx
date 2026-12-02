import { Button, Tooltip } from '@mui/material';
import {
  DataGrid,
  type GridColDef,
  type GridSortModel,
} from '@mui/x-data-grid';
import { transactionFields, type TransactionGridRow } from './transactionData';

interface DictionaryDataGridProps {
  rows: TransactionGridRow[];
  sortModel: GridSortModel;
  onSortModelChange: (model: GridSortModel) => void;
  onEdit: (row: TransactionGridRow) => void;
  showAllDatabaseStatuses: boolean;
}

function displayValue(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

function DictionaryDataGrid({
  rows,
  sortModel,
  onSortModelChange,
  onEdit,
  showAllDatabaseStatuses,
}: DictionaryDataGridProps) {
  const columns: GridColDef<TransactionGridRow>[] = [
    ...transactionFields.map((field): GridColDef<TransactionGridRow> => ({
      field: field.field,
      headerName: field.field,
      width: field.width,
      minWidth: field.width,
      type: field.type === 'integer' || field.type === 'decimal' ? 'number' : 'string',
      sortable: true,
      editable: false,
      renderCell: (params) => displayValue(params.value),
    })),
    ...(showAllDatabaseStatuses ? [{
      field: 'source',
      headerName: 'Exists in',
      width: 125,
      sortable: true,
    } satisfies GridColDef<TransactionGridRow>, {
      field: 'replicationStatus',
      headerName: 'Replication status',
      width: 170,
      sortable: true,
      renderCell: (params) => {
        const conflictDetails = Object.entries(params.row.conflicts)
          .map(([field, values]) => (
            `${field}: MongoDB=${displayValue(values.mongo)}, PostgreSQL=${displayValue(values.postgres)}`
          ))
          .join('\n');
        return (
          <Tooltip title={conflictDetails || params.row.replicationStatus} arrow>
            <span>{params.row.replicationStatus}</span>
          </Tooltip>
        );
      },
    } satisfies GridColDef<TransactionGridRow>] : []),
    {
      field: '__edit',
      headerName: '',
      width: 90,
      minWidth: 90,
      sortable: false,
      filterable: false,
      disableColumnMenu: true,
      renderCell: (params) => (
        <Button
          size="small"
          onClick={(event) => {
            event.stopPropagation();
            onEdit(params.row);
          }}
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
      getRowId={(row) => row._rowId}
      onRowDoubleClick={(params) => onEdit(params.row)}
      hideFooter
      sortingMode="client"
      sortModel={sortModel}
      onSortModelChange={onSortModelChange}
      disableRowSelectionOnClick
      sx={{
        height: '100%',
        width: '100%',
        minWidth: 0,
        border: 0,
        '& .MuiDataGrid-columnHeaders': { backgroundColor: 'grey.50' },
      }}
    />
  );
}

export default DictionaryDataGrid;
