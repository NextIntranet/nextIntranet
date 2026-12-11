---
title: Kits
description: Components made of other components - live stock from their parts, assembling in advance, and how BOMs, reservations and sales orders use them.
---

# Kits

A **kit** is a component made of other components. A footprint "M1" in a BOM is one
line, but on the board it takes a screw and two nuts; a "camera kit" sold to a customer is
a camera and a flash disk. Make that component a kit and list its parts: everything that
uses it (BOMs, reservations, sales orders) then takes the parts.

A kit is a normal component. It has a category, it is found by search, the KiCad library
and BOM matching link to it, and it can be put in the price list like any other.

## Parts

On the component page, **Make it a kit** (in the **Kit** section) and add its parts: search
the warehouse and give the quantity per kit. Quantities and notes can be changed in place.

A part can be a kit itself: a "camera mount" can be 4 × "M1 screw set" + 2 washers. Nested
kits are expanded down to plain components, however deep. A kit cannot contain itself,
not even through another kit; adding such a part is refused.

## Stock: assembled and live

A kit has stock in two ways at once:

- **Assembled**: kits put together in advance and kept in a packet, like any other
  component.
- **From parts**: how many more kits its free parts can still make in that warehouse. It
  is the smallest whole number the parts allow; the part that runs out first is shown as
  **Limited by**.

The **Kits by warehouse** list shows "5 assembled + 20 from parts, 8 reserved · 17 free"
per warehouse; the stock summary and the warehouse list show the same. In the component
list a kit carries the **kit +N from parts** badge.

A nested kit counts its own assembled kits first, then its parts.

### Assemble in advance and take apart

**Assemble in advance** (choose a location, give a count) takes the parts out of the
location's warehouse (a nested kit's assembled stock first) and puts the finished kits
into a packet there. The kits are priced at what the parts were worth. When parts are
short, nothing is booked and the message lists what is missing.

**Take apart** under it puts kits of a packet back into their parts, into packets at the
same location. Both steps are stock operations with their own history.

## Using a kit

Wherever a kit is used, **assembled kits go first and the parts cover the rest**:

- **Reservations** (manual, BOM, sales order) of a kit hold its assembled stock first; what
  that does not cover holds the parts. The part's page lists such a hold with the original
  reservation and "(kit …)" after it.
- **Production**: placing a kit line without scanning a bag takes the assembled kits, then
  the parts, in the BOM's warehouse. Undoing the placement returns all of it.
- **Sales orders**: issuing the material books assembled kits, then parts; the line's cost
  is what all of it was worth. **Request missing** asks for the kit's parts, never for the
  kit itself.

## Cost

A kit without an internal price costs what its parts cost (their last purchase price, else
their internal price, nested kits included). Setting an internal price overrides it.

## MCP

`set_kit_parts`, `assemble_kit` and `disassemble_kit` keep kits through MCP;
`get_component_detail` returns `is_kit` and the `kit` block (parts, cost, and per warehouse
`assembled`, `can_make`, `free`, `limited_by_name`). See [MCP integration](../settings/mcp.md).
