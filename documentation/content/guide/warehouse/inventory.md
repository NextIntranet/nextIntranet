---
title: Inventory (stocktaking)
description: Count what is really in the warehouse and print a report with its value.
---

# Inventory (stocktaking)

During inventory you go from shelf to shelf, count the bags and enter what you found. The intranet corrects the
counts, shows what is left to do and makes a report with the value of the warehouse.

## Start a campaign

A campaign is one inventory, for example *Year-end inventory 2026*. Open **Warehouse → Inventory**, where all
campaigns are listed, and click **Add campaign**. Enter a name and target date, choose who takes part and switch **Open campaign** on.

Only one campaign can be open at a time. You can also count without a campaign, for example when you notice a wrong
count; it is then saved as a one-off correction.

## Count

In **Warehouse → Inventory** click **Do inventory**.

![Counting page with the campaign progress, the scanned bag and its recorded count](../../img/inventory.webp)

1. Scan the label of the **shelf**, or choose the location. The bags that still have to be counted there are listed.
2. Scan a **bag** or pick it from the list.
3. Count the parts, enter the number and click **Record inventory**.
4. Go on with the next bag.

With **Check location on scan** on, you are warned when a scanned bag belongs to another shelf, and you can move it to
this one right there.

For many bags in one place, **Packet list** is faster: it is a table where you type the counts in a row.

## See what is left

**Packet status** shows the progress for each room and shelf.

![Progress of the inventory for each location](../../img/inventory-status.webp)

## Finish

When everything is counted, open the campaign, click **Edit** and switch **Open campaign** off. Bags you did not count
keep their old counts.

## Valuation report

Open the campaign and click **Download report**. Choose what the PDF should contain, for example single bags, items
that were not counted or items without a price, and click **Generate PDF**. The value of a bag is the counted quantity times its
price at the time of counting, see [Pricing](pricing.md#inventory-pdf-report).

## Related topics

- [Scanning barcodes](../scanning.md)
- [Packets & stock operations](packets.md)
