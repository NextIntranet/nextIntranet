---
title: Accounting
description: Record income and expenses and see what you earned.
---

# Accounting

Accounting keeps a simple record of money: what came in, what went out and what it was for. It corresponds to Czech *daňová evidence* (tax
records), where the day the money moved is what counts. Each entry can be connected to the order, purchase or supplier it belongs to, so
later you do not have to search for the reason.

It does not replace an accountant or a tax return, and it is not double-entry bookkeeping.

![Accounting overview with totals, categories and months](../img/accounting.webp)

## Set up

Accounting is off until an administrator turns it on in **Settings → Accounting**. Then create a **book** there, one for each company
or person you issue documents for (a [seller profile](sales/orders.md#setup)). The usual categories of income and expenses are created with it and can be changed.

## Add income or an expense

Open **Accounting → Entries** and click **Income** or **Expense**.

![Form for a new expense](../img/accounting-entry.webp)

1. Enter the **amount**, currency and the **date** the money moved.
2. Choose the **category**.
3. Write who it was to or from, and the number of the invoice or receipt.
4. Under **Linked to**, find the order, purchase, supplier or another thing it is about.
5. Click **Add entry**, or **Add and attach files** to add the receipt.

**Save as draft** keeps the entry for later. A draft has no number and does not count in the totals.

A refund is entered as a negative amount. An amount in another currency is converted by the rate in **Settings → Currencies**.

## Less typing

- **Sales** — when a payment or an expense is recorded on an [order](sales/orders.md), the book can prepare the entry itself. In
  the settings of the book choose whether it makes nothing, a draft to confirm, or a finished entry.
- **Propose from sales** on the overview does the same for older payments.
- **Purchases** — **Record payment** in the Accounting card on a purchase opens an expense that is already filled in and linked.

Orders, purchases and suppliers have an **Accounting** card with their entries.

## Read the overview

Choose the year at the top right.

- **Income**, **Expenses** and **Result** — totals of the year.
- **Tax base** — only entries that count for tax. Whether an entry counts is set by its category and can be changed on the entry.
- **By category** and **Month by month** — where the money went and when.
- **Flat-rate expenses** — what the tax base would be with a flat rate of 40, 60 or 80 % instead of real expenses.
- **Entries not linked to anything** — a reminder to add what they belong to.

## Access

You need the `accounting` area: `read` to look, `write` to add entries, `admin` for the settings. See
[Permissions](settings/permissions.md).

## Related topics

- [Orders & documents](sales/orders.md)
- [Purchases](warehouse/purchases.md)
