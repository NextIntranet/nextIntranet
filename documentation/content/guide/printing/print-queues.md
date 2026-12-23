---
title: Print queues
description: Collect labels and print them together, on a label printer or on A4 sheets.
---

# Print queues

A print queue is a pile of labels waiting to be printed. Put labels into it while you work and print them all
at once. To print one label right away you do not need a queue, see [Label printer](label-printer.md#printing).

## Add labels

On the page of a component, bag or location, the button next to the printer icon adds its label to your default queue;
the arrow offers the other queues. When you [receive a purchase](../warehouse/purchases.md#receiving-and-stocking), labels
of all received bags can be added in one step.

## Print

Open **Warehouse → Print queue** and choose a queue.

![Print queue with labels waiting and one already printed](../../img/print-queue.webp)

- **Print to PDF** makes a PDF you can print on any printer. Choose the format of your paper.
- **Station printing** sends the labels to a label printer connected through [NextIntranet Station](../settings/hardware.md). Only labels not
  printed yet are sent, and then they are marked **Printed**.

### Formats

| Format | For |
|---|---|
| **Single label** | Label printer with a roll, one label after another. |
| **A4 2 × 7, 3 × 7, 4 × 10** | Sheets of self-adhesive labels for an ordinary printer: columns × rows. |

What the label looks like is set by the [label template](label-templates.md).

## Queues

**New queue** makes another one, for example for shelf labels. A queue can be public or only yours. **Set default** chooses the one
labels go to. **Upload document** adds any PDF to the queue.

## Related topics

- [Label printer](label-printer.md)
- [Label templates](label-templates.md)
- [Rendering over the API](../../developer/api.md#print-rendering)
