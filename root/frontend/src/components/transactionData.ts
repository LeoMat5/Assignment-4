export const transactionFields = [
  { field: 'Transaction_ID', type: 'text', editable: false, width: 170 },
  { field: 'Order_ID', type: 'text', editable: true, width: 150 },
  { field: 'Customer_ID', type: 'text', editable: true, width: 150 },
  { field: 'Customer_Name', type: 'text', editable: true, width: 180 },
  { field: 'Customer_Age', type: 'decimal', editable: true, width: 130 },
  { field: 'Customer_Gender', type: 'text', editable: true, width: 150 },
  { field: 'Customer_Segment', type: 'text', editable: true, width: 170 },
  { field: 'Order_Date', type: 'date', editable: true, width: 145 },
  { field: 'Order_Time', type: 'time', editable: true, width: 140 },
  { field: 'Sales_Channel', type: 'text', editable: true, width: 150 },
  { field: 'Store_ID', type: 'text', editable: true, width: 130 },
  { field: 'Store_Name', type: 'text', editable: true, width: 180 },
  { field: 'Country', type: 'text', editable: true, width: 150 },
  { field: 'Region', type: 'text', editable: true, width: 150 },
  { field: 'City', type: 'text', editable: true, width: 150 },
  { field: 'Product_ID', type: 'text', editable: true, width: 140 },
  { field: 'Product_Name', type: 'text', editable: true, width: 200 },
  { field: 'Product_Category', type: 'text', editable: true, width: 170 },
  { field: 'Product_Subcategory', type: 'text', editable: true, width: 180 },
  { field: 'Quantity', type: 'integer', editable: true, width: 120 },
  { field: 'Unit_Price', type: 'decimal', editable: true, width: 130 },
  { field: 'Discount_Percentage', type: 'decimal', editable: true, width: 180 },
  { field: 'Sales_Amount', type: 'decimal', editable: true, width: 145 },
  { field: 'Cost_Amount', type: 'decimal', editable: true, width: 140 },
  { field: 'Profit', type: 'decimal', editable: true, width: 130 },
  { field: 'Payment_Method', type: 'text', editable: true, width: 160 },
  { field: 'Order_Status', type: 'text', editable: true, width: 145 },
  { field: 'Shipping_Method', type: 'text', editable: true, width: 160 },
  { field: 'Delivery_Days', type: 'decimal', editable: true, width: 150 },
  { field: 'Return_Flag', type: 'text', editable: true, width: 130 },
  { field: 'Return_Reason', type: 'text', editable: true, width: 180 },
  { field: 'Sales_Representative', type: 'text', editable: true, width: 190 },
  { field: 'Promotion_Code', type: 'text', editable: true, width: 160 },
  { field: 'Customer_Rating', type: 'decimal', editable: true, width: 155 },
  { field: 'Inventory_Level', type: 'decimal', editable: true, width: 155 },
  { field: 'Order_Year', type: 'integer', editable: true, width: 130 },
] as const;

export type TransactionField = (typeof transactionFields)[number]['field'];
export type TransactionValue = string | number | null;
export type TransactionRecord = Record<TransactionField, TransactionValue>;
export type TransactionSource = 'MongoDB' | 'PostgreSQL' | 'Both';

export interface TransactionGridRow extends TransactionRecord {
  _rowId: string;
  _mongoId?: string;
  _postgresCtid?: string;
  source: TransactionSource;
  replicationStatus: 'N/A' | 'Synchronized' | 'Conflict';
  conflicts: Partial<Record<TransactionField, { mongo: unknown; postgres: unknown }>>;
  versions: { mongo?: string; postgres?: string };
}

export type TransactionFormValues = Record<TransactionField, string>;

export const editableTransactionFields = transactionFields.filter(
  (field): field is (typeof transactionFields)[number] & { editable: true } => field.editable,
);
