# Tally Desk: plan for the first version

*Owner: Meera Shah. Last edited 14 March.*

## Who it's for

Sole traders and very small shops that keep their own books. They are comfortable with a spreadsheet, not with accounting jargon,
and they do not want their data in someone else's cloud.

## The problem

- Cloud bookkeeping tools charge a monthly fee for features a one-person business never uses.
- Receipts live in shoeboxes and phone galleries.
- At year end the accountant asks for a tidy ledger and gets a pile of screenshots.

## What the first version does

1. **Record income and expenses.** A quick-entry form with date, amount, category, and VAT rate. Enter saves and clears the form.
2. **Attach a receipt.** Drag an image or PDF onto an entry. The file is copied into the app's data folder.
3. **Bank statement import.** Import a CSV statement and match lines to existing entries.
4. **Categories.** A starter list that can be renamed and extended.
5. **Year-end export.** A ZIP with the ledger as CSV and every receipt, named by date.
6. **Works offline, always.** Nothing leaves the computer unless the person exports it.

## Out of scope for now

- Invoicing
- Multi-currency
- Syncing between computers
- Tax filing

## Constraints

- Windows and macOS desktop app; the owner packages it.
- Data in a local SQLite file the person can find and back up.
- Opening a ledger with 20000 entries must take under 2 seconds.
- Auto-update is wanted later, not in this version.

## How we'll know it works

- A shop owner records a week of takings in under 5 minutes.
- The year-end ZIP is accepted by the accountant without questions.
