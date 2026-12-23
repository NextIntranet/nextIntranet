---
title: Label templates
description: Design what your labels look like.
---

# Label templates

A template says what is printed on a label and where: the name, the code, your logo. There can be different templates for components,
bags and locations, and for different sizes of labels.

Open **Settings → Label templates**. You need to be an administrator.

![Label designer with a bag label: code, name and location](../../img/label-designer.webp)

## Make your own label

1. Start from a template that is close to what you want and click **Duplicate**, or click **New template**.
2. Choose the **Label type**: packet, location or component.
3. Set **Width** and **Height** to the real size of your label in millimetres.
4. In the **Designer**, add a text, barcode, logo, line or rectangle and drag it where you want it. Click an element to change its
   content and size.
5. Look at the **Preview**. It uses sample data.
6. Tick the **Supported formats** the label is for, e.g. *Single label* for a label printer.
7. Tick **Default** if it should be used without choosing, and click **Save changes**.

Print one label and measure it before you print a hundred.

A template that is not **Enabled** is not offered for printing, but is not lost.

The **JSON** tab shows the same template as text, for copying it to another intranet. Its format is described
[for developers](../../developer/api.md#label-template-definition).

## Related topics

- [Print queues](print-queues.md)
- [Label printer](label-printer.md)
