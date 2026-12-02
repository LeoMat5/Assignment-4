export const TRANSACTION_FIELDS = [
    "Transaction_ID",
    "Order_ID",
    "Customer_ID",
    "Customer_Name",
    "Customer_Age",
    "Customer_Gender",
    "Customer_Segment",
    "Order_Date",
    "Order_Time",
    "Sales_Channel",
    "Store_ID",
    "Store_Name",
    "Country",
    "Region",
    "City",
    "Product_ID",
    "Product_Name",
    "Product_Category",
    "Product_Subcategory",
    "Quantity",
    "Unit_Price",
    "Discount_Percentage",
    "Sales_Amount",
    "Cost_Amount",
    "Profit",
    "Payment_Method",
    "Order_Status",
    "Shipping_Method",
    "Delivery_Days",
    "Return_Flag",
    "Return_Reason",
    "Sales_Representative",
    "Promotion_Code",
    "Customer_Rating",
    "Inventory_Level",
    "Order_Year",
] as const

export type TransactionField = (typeof TRANSACTION_FIELDS)[number]
export type TransactionValue = string | number | null
export type TransactionRecord = Record<TransactionField, TransactionValue>
export type TransactionPatch = Partial<Omit<TransactionRecord, "Transaction_ID">>

export const TRANSACTION_INTEGER_FIELDS = [
    "Quantity",
    "Order_Year",
] as const satisfies readonly TransactionField[]

export const TRANSACTION_DECIMAL_FIELDS = [
    "Customer_Age",
    "Unit_Price",
    "Discount_Percentage",
    "Sales_Amount",
    "Cost_Amount",
    "Profit",
    "Delivery_Days",
    "Customer_Rating",
    "Inventory_Level",
] as const satisfies readonly TransactionField[]

export const TRANSACTION_NUMERIC_FIELDS = [
    ...TRANSACTION_INTEGER_FIELDS,
    ...TRANSACTION_DECIMAL_FIELDS,
] as const satisfies readonly TransactionField[]

export const TRANSACTION_DATE_FIELDS = ["Order_Date"] as const
export const TRANSACTION_TIME_FIELDS = ["Order_Time"] as const

export const TRANSACTION_EDITABLE_FIELDS = TRANSACTION_FIELDS.filter(
    (field): field is Exclude<TransactionField, "Transaction_ID"> => field !== "Transaction_ID",
)
