---
title: Harbor Reports
owner: Finance Operations
version: 3
status: approved
---

# Harbor Reports

## Overview

Finance analysts at mid-sized logistics companies spend two days each month stitching spreadsheets into the board pack.
Harbor Reports is a web app that pulls the ledger exports they already have and builds the monthly pack for them.

## Users

- **Finance analyst**: builds the monthly pack and answers follow-up questions from the CFO.
- **CFO**: reads the pack, drills into a number, never edits.
- **Auditor** (read-only, external): needs a trail of who changed what.

## Problems

1. Numbers in the pack drift from the ledger because they are pasted by hand.
2. Nobody can say which version of the pack went to the board.
3. The CFO's follow-up questions take a day to answer.

## Features

### Ledger import
Upload a CSV or XLSX ledger export and map its columns once; later uploads reuse the mapping.

### Monthly pack
- Profit and loss by cost centre
- Cash-flow summary with a waterfall chart
- **Variance commentary** - analysts add a note beside any line that moved more than 10%

### Drill-down
Click any number to see the ledger rows behind it.

### Export to CSV
Download any table in the pack as CSV, up to 100000 rows.

### Sharing and sign-off
- Share a read-only link with the CFO
- Sign-off locks the pack and records who signed and when

## Success measures

| Measure | Target |
|---|---|
| Time to build the monthly pack | under 2 hours |
| Numbers that differ from the ledger | 0 |
| Packs signed off in the app | 90% within 3 months |

## Constraints

- Ledgers of up to 500000 rows must import in under a minute.
- Sign-in with the company's Microsoft account; no separate passwords.
- Data stays in the EU.

## Out of scope

- Forecasting and budgets
- Posting back to the ledger
- Mobile layout
