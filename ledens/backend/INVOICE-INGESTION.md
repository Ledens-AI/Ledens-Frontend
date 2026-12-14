# Invoice ingestion

`POST /api/v1/facturas/ingesta` accepts authenticated requests from the SharePoint flow.
The secret must be a random base64url token (32+ random bytes). Only its SHA-256 is
configured as `INGEST_TOKEN_SHA256` in the backend. Do not reuse website sessions.
Requests are authenticated before the 6 MB JSON parser runs. Raw files are limited
to 4 MB and PDF/PNG/JPEG. The other API endpoints retain their 64 KB limit.

## Configuration

- `INGEST_TOKEN_SHA256`: lowercase hexadecimal SHA-256 of the bearer token.
- `INGEST_SITE_URL`: `https://ledenses.sharepoint.com/sites/ledens.es`.
- `INGEST_FOLDER`: `datasource/Landing facturas`.
- `INGEST_ARCHIVE_ROOT`: `datasource`.
- `DI_ENDPOINT`: approved Document Intelligence resource endpoint.
- `DI_KEY`: Key Vault-backed Container App secret reference.
- Existing `DATABASE_URL` and `DATABASE_SSL` remain in use.

Migration 004 adds two ingestion tables. It does not replace or alter the existing
accounting fields or legacy import IDs. The accounting tables must already exist
for the endpoint to work. There is one document per SHA-256, with separate source
records for duplicate uploads. A source with changed content returns 409 instead
of silently replacing a previously processed invoice. Transaction-scoped advisory
locks and unique constraints enforce this across replicas.

## Contract

```json
{
  "site_url": "https://ledenses.sharepoint.com/sites/ledens.es",
  "library": "Shared Documents",
  "folder": "datasource/Landing facturas",
  "item_id": "123",
  "filename": "invoice.pdf",
  "content_base64": "..."
}
```

202 means the document and source were committed durably. 200 means replay or
duplicate. Always inspect `duplicate`: a different source with identical bytes
must remain in Landing for review and must not move the canonical original again.

The flow calls `POST /:ingestion_id/process` every five seconds (maximum 15 minutes).
The first call starts prebuilt-invoice analysis; later calls poll its stored
operation URL. Status is durable across flow retries and backend restarts.
PDFs longer than two pages (Document Intelligence F0 reads two at most) send two pages to the OCR: page 1 (number, date) and page 2, or page 3 instead when the text layer of the first three pages shows the total (`Total factura`, `Importe total`, `Total a pagar`, `TOTAL:`…; not `Subtotal`) only on page 3. Scans without text send pages 1 and 2. The stored hash, duplicate detection and the archived original are always the complete file. A PDF held earlier as `f0_page_limit` is analysed when it arrives again (replay or re-upload, which is then reported as non-duplicate so the Logic App processes it). Encrypted/unreadable PDFs, or one whose first page cannot be extracted, go directly to `review`.

Direction: our tax id (`BRIDGE_BUSINESS_TAX_ID`, B19753805) as seller makes the invoice `Cobrar`, as buyer `Pagar`. A supplier invoice where the OCR does not find ours (utilities, telecoms…) is still `Pagar` when the seller has a valid tax id that is not ours; that tax id's confidence is the direction confidence, so it must reach `INVOICE_MIN_CONFIDENCE`. Without a seller tax id, or with ours on both sides, it stays in `review` as `invoice_direction_requires_review`. An invoice held for that reason before this rule is analysed again when it arrives again, unless its document already has bank links.
The original stays in SharePoint. Temporary bytes in PostgreSQL are cleared after
OCR finishes or the document is sent to review. There is no extra original-file
archive in Azure storage.

Only one detected invoice with a valid `InvoiceDate` at confidence >= 0.90 produces
`ready`. The quarter is calculated from that date, never from upload/registration
date. Other extracted fields remain subject to accounting review; no bank Bridge
is fabricated. `review_state` remains `pendiente_revision`.

The flow resolves an existing quarter folder by ignoring spaces in its name.
Missing or ambiguous folders fail visibly rather than creating a new filing scheme.
Move file must use conflict behavior 0 (fail), never overwrite/rename. Only after
the successful SharePoint move does `POST /:id/archive` update `enlacearchivo`.
Its body is `{ "archive_url": "https://..." }`, validated against the expected
site, root, quarter and original filename. Archive acknowledgment is idempotent.

## Power Automate

The active production automation is **Azure Logic Apps Consumption**, named
`ledens-invoice-ingestion` in `rg-ledens` (West Europe), polling every five minutes.
Power Automate was suspended because HTTP requires Premium, and remains a reference.
No Power Automate Premium subscription was purchased.

`ledens/infra/deploy-invoice-logicapp.ps1` reproduces the Logic App using the live
SharePoint connector schema. Its default is Disabled; after authorizing the new
SharePoint connection, pass `-Enable`. Existing authenticated connections are
preserved. The Logic App's system identity can read only the `invoice-ingest-token`
secret in Key Vault. It fetches that secret during the run: no ingestion credential
is embedded in the workflow definition. Secure outputs also cover the trigger
(SharePoint may return invoice thumbnails), and run history retention is seven days.

Live verification: a synthetic PDF uploaded through the OneDrive sync folder was
received, extracted as 30 September 2025, moved to the existing `3T-2025` folder and
acknowledged in PostgreSQL. An identical copy produced no second document and
remained in Landing. A synthetic document without a date stayed pending review.

### Legacy Power Automate template

Generate a secret-free update using `ledens/infra/build-invoice-flow.mjs` with the
current flow JSON, output path and API URL. Preserve its existing SharePoint
connection. Replace `__LEDENS_INGEST_TOKEN__` only in memory during deployment,
using the Key Vault secret `invoice-ingest-token`. Never commit the resulting
secret-bearing definition. HTTP action headers are visible to flow editors;
restrict flow ownership accordingly and rotate via Key Vault + flow update.
Secure inputs and outputs hide invoices and credentials in run history.

HTTP is a Premium Power Automate action; the owner needs a suitable license.
The existing trigger polls once per minute. It is not a local filesystem watcher:
local arrivals trigger after OneDrive finishes syncing the file into SharePoint.
Use one invoice per file. Large/unsupported files, same-name overwrites and moved
existing files require operator follow-up. A failed move leaves ingestion `ready`;
if a move succeeded but acknowledgment failed, confirm the actual SharePoint
location before resubmitting the archive acknowledgment. Do not blindly overwrite.

## Verification

`npm test` includes an isolated PostgreSQL-compatible PGlite suite for ingestion,
PDF limits, authentication, OCR decisions and source/content replay. Existing auth
integration tests additionally require a real `DATABASE_URL` and otherwise skip.
Test actual OCR, two identical arrivals and the final moved file in SharePoint
before processing real invoices. No automatic bank allocation is implemented here.

Store tickets (e.g. OBRAMAT in-store sales, «DUPLICADO»): page 1 is only a header, date and items are on page 2 and the totals on page 3 under «Total TTI (EUR)». `Total TTI`/`Total TTC` count as the invoice total («Total IVA» alone does not), and when the total is on page 3 behind a page 1 with under 300 characters of text, pages 2 and 3 are sent instead of 1 and 3.

An explicit resend (Logic App resubmission or re-upload) of an invoice held in review reads it again when its reason came from the OCR reading (`invoice_direction_requires_review`, `invoice_date_requires_review`, `invoice_total_requires_review`, `invoice_currency_requires_review`, `invoice_fields_require_review`) and no bank movement is linked to its document; `f0_page_limit` too. Other reasons stay in review.

Text-layer corroboration (PDFs): `process` reads the text of the pages sent to the OCR and passes it to `extractInvoice`, which only uses it to confirm what the OCR read:
- **Total:** after each total label (`TOTAL_TEXT`, up to the next one) the printed amounts are taken; one repeated amount is the total; an amount followed by 0,00 and no other amount but itself is the total at 0 % VAT (base, VAT 0,00, total: international transport, intra-EU — behind a column header such as «TOTAL (EUR)» the total may fall past the 90-character window); otherwise the one that is the sum of two others (base + VAT). If the OCR total is among them its confidence becomes `TEXT_CONFIDENCE` (0.9); if the OCR found no total and the text gives exactly one, that one is used (currency EUR when the text shows €/EUR). Two different totals: nothing is taken.
- **Direction:** when its confidence is below 0.5, it becomes 0.9 if the tax id that set it (our NIF as customer, or the supplier's) is printed in the text. The text never sets a direction the OCR did not read.
`extracted.corroborated` says what was confirmed. Scans and images have no text and keep the OCR values.

Buyer label in the text (PDFs): when the OCR placed no tax id on either side (no direction), `buyerFromText` looks at the PDF text: our NIF printed within 160 characters after a buyer label (`CLIENTE`, `Datos del cliente`, `Facturar a`, `Receptor`, `Adquiriente` — fuel station invoices: «Datos Fiscales Adquiriente» —, `Bill to`, `Customer`, `Destinatario`) — also as an EU VAT number, `ESB19753805` or `ES B19753805` — plus at least one other Spanish tax id, or with none a foreign supplier's VAT number with its country code glued to it (`IE4749148U`, `FOREIGN_VAT`: EU codes, `GB`, `XI`, six digits in a row; an IBAN printed in groups is not one), makes it a supplier invoice to pay (`Pagar`, direction confidence 0.9, `corroborated.direction = 'customer_label_in_text'`); a single other tax id is stored as the supplier's. Our own issued invoices print our NIF as issuer, before the client label, so they are not matched; a direction the OCR did set is never overridden. Photos and scans (no text layer) are read the same way from the OCR's own text, with the confidence of the OCR words that read our NIF (`customer_label_in_ocr_text`): a fuel station invoice issued on behalf of the fuel company prints no tax id for the station and the company's CIF only in its footer, which is then the supplier's.
