# Debts and purchases from Rivhit: what is known and what is assumed

Written on 27.12.2026, while Rivhit's API answered 504 to everything. **Nothing here about debts, invoices, receipts or
reports was seen live.** Three grades are used:

- **LIVE**: seen in real answers before (docs/quotes/CONTRACT.md, or a function that runs in production).
- **DOC**: written in Rivhit's public reference, https://rivhit-api.readme.io/reference (each page is also an OpenAPI file:
  add `.md` to its address). Read on 27.12.2026.
- **ASSUMED**: neither. The code works by it, and the last column says what notices when it is wrong.

The reference has mistakes of its own (`"error_code": "0,"`, `Customer.List` shown with one object in place of a list,
`Document.List` as a bare list although the live answer has `document_list`), so DOC is not proof either.

## What Rivhit offers

`RivhitOnlineAPI.svc/<Method>`, POST, JSON with `api_token`; `error_code` 0 is good (LIVE). 200 calls a minute (LIVE).

| In the help list | Method | Asks for | Gives | Used |
|---|---|---|---|---|
| GetCustomerOpenDocuments | `Customer.OpenDocuments` | nothing is required; `customer_id`, `document_type`, `from_date`, `until_date`, `by_produce_date`, `accounting_only`, `no_accounting`, `agent_id` | open documents with total, paid, balance, due date | yes: the debts |
| GetCustomerBalance | `Customer.Balance` | `customer_id` | one number | no: `Customer.List` has it for all in one call |
| (Customer list) | `Customer.List` | nothing | cards, with `balance` and `customer_type` | yes: to compare |
| GetCustomerClosedDocuments | `Customer.ClosedDocuments` | as open, and `cartis_code` | closed documents and what closed them (`closing_list`) | no: closed is not owed |
| GetCustomerObligo | `Customer.Obligo` | not in the reference | not in the reference | no |
| GetCustomerJournalReport | `Customer.JournalReport` | `customer_id`, `year`, `only_open`, `all_years` | the card, movement by movement | no: one call for each customer |
| GetDocumentList | `Document.List` | from/to of type, customer, date, number | documents without lines | yes: the invoices |
| DocumentDetails | `Document.Details` | type and number | one document with `items[]` and `payments[]` | yes: their lines, one call each |
| GetReceiptList | `Receipt.List` | from/to of type, customer, date | receipts | yes |
| GetPaymentList | `Payment.Report` | dates of making and of value | every check and transfer | no |
| DocumentSumReport | `Company.SummaryReport` | year, month | sums by type of document, by type of receipt | no; good for comparing by hand |
| ItemSaleReport | `Item.SaleReport` | two dates | quantity and sum of every product | no: we add up the lines ourselves; good for comparing |
| GetItemPurchaseHistory | `Item.History` | `item_id` | who bought it, when, at what price | no: one call for each product |
| PnLReport | `Accounting.PnLReport` | `year`, `from_month`, `to_month` | `account_id, account_name, balance, pnl_code, pnl_name` | yes, as it is |
| GetVatReport | `Accounting.VatReport` | year, month | `income, exempt_income, vat` | no |
| JournalsReport | `Accounting.JournalsReport` | one `date` | the journal of a day | no |

`Monitor.Get` ("API usage of today") exists as well and is not in the reference.

## Fields the code reads

| Method | Field | Grade | Read as | What notices a mistake |
|---|---|---|---|---|
| `Document.TypeList` | `data.document_type_list[]`: `document_type`, `document_name`, `is_accounting` | DOC | an invoice is a type with `is_accounting` | refused (`SHAPE`) when a field is missing |
| | credit = the name holds "זיכוי" | **ASSUMED** | takes away from debt and sales | `select * from collect_types` on the first day |
| `Customer.OpenDocuments` | without `customer_id` it gives everybody | **ASSUMED** (DOC: only the token is required) | all debts in one call | the count of customers; the comparison of five |
| | `accounting_only: true` leaves out quotes and orders | DOC | and what comes all the same is left out by its type | |
| | `data.open_documents[]`: `document_type`, `document_number`, `customer_id`, `customer_name`, `total_amount`, `paid_amount`, `issue_date`, `due_date` | DOC | | refused when missing |
| | `balance` = what is left of THIS document | **ASSUMED** (DOC says "Customer Balance", its example 10 = 10 − 0) | the debt | every reading: when it is not total − paid in more than 5% of the rows, all is refused |
| | a credit or a payment without an invoice is in the list too, and `is_receipt` marks a payment as in `ClosedDocuments` | **ASSUMED** | with a minus | the balance of the card differs, and the page says so |
| | `until_date` far ahead gives also what falls due later (DOC: "last date to display, default: current day"; by due date or by issue date is not said, so the default is not used) | **ASSUMED** | all that is open | the comparison of five, with a customer who has a sum that is not due yet |
| | the documents of suppliers may come too | **ASSUMED** | left out when the card is of kind 20 and up | |
| | `due_date` missing = no date, and then never late | **ASSUMED** | | |
| `Customer.List` | `data.customer_list[]`, `customer_id` | LIVE | | |
| | `balance`, `customer_type` (1 customer, 20 supplier, 60 agent) | DOC | shown only when it differs from the open documents | |
| | `balance` above 0 = the customer owes | **ASSUMED** | | the comparison of five |
| `Document.List` | from/to of types and dates, `data.document_list[]`, `document_type`, `document_number`, `document_date`, `amount`, `customer_id`, `customer_name`, `is_cancelled` | LIVE for quotes; **ASSUMED** the same for invoices | | another month, or a number twice, is refused |
| | `amount` is with VAT | LIVE for quotes; **ASSUMED** for invoices | sales with VAT | must equal `document_total` of the details |
| | a cancelled invoice stands beside another document that takes its sum away | **ASSUMED** (LIVE for quotes: a reversal with a minus) | both are added up, so the sum is 0 | a month compared with `Company.SummaryReport` or Rivhit's screen |
| `Document.Details` | `items[]`: `line, item_id, catalog_number, description, quantity, price_nis, total_line`; `document_total` | LIVE for quotes; DOC for invoices | | lines that do not fit the total are refused |
| | whether `price_nis` of an invoice is with VAT | not needed | the price of a unit = its share of `document_total` | |
| `Receipt.List` | `data.receipt_list[]`: `receipt_type, receipt_number, receipt_date, amount, customer_id, customer_name, is_cancelled` | DOC | shown on the customer's card; never taken off a debt | refused when missing |
| `Accounting.PnLReport` | `data.pnl_report[]`, the five fields | DOC | shown as it is, by `pnl_name` | |
| | which sign means income, and which `pnl_code` | not documented | so no profit is worked out | |

Dates are `DD/MM/YYYY`; the reference shows them with ` 00:00:00` behind as well. Both are read, nothing else is.

"There is nothing" may come as an empty list (LIVE for `Document.List`) or as error −2 `NO_DATA_FOUND`, with HTTP 200 or 500 (DOC).
Both are read as an empty answer, and an empty answer never takes away what we have.

## Income and expenses

By the reference it can be read: `Accounting.PnLReport` gives the balance of every account with its group. It shows only what is
entered in Rivhit. When the expenses are kept by the accountant and not there, they will be missing, and that cannot be known before the
first answer. So the page shows Rivhit's groups and sums, says that, and works out no profit.
