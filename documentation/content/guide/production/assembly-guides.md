---
title: Assembly guides
description: Step-by-step build instructions in Markdown with warehouse parts, photos and 3D models; tracked builds and booking the finished product into the warehouse.
---

# Assembly guides

**Assembly guides** are build instructions for anything that is put together by hand — a 3D
printed enclosure, a cable harness, a mechanical jig. A guide is a Markdown document; every
build made from it is tracked step by step, takes its parts out of the warehouse and ends with
the finished product in stock.

Guides have their own page, **Productions → Assembly guides** (`/production/assembly-guide`),
with their own list of products, separate from **PCB assembly** (`/production/pcb-assembly`).
Every product is one or the other: a PCB assembly product has BOM series, an assembly guide
product has guides. A board is not a product of the assembly — it is built in PCB assembly,
booked into the warehouse as its warehouse item and used in a guide as an ordinary part.

On the page, create a product in the **Products** list, set the warehouse item finished units
are booked as and the labour cost, and write its guides. **All products** shows every guide
and build. A product with guides or finished units cannot be deleted.

Assembly guides can be turned off for the whole installation in **Settings → Production**
(production admin only). The page, its API and its MCP tools are then unavailable;
nothing is deleted and PCB assembly is not affected.

![Guide editor: text on the left, preview with material on the right](../../img/assembly-guide.webp)

## Writing a guide

Every level-2 heading (`## …`) starts a step. The text before the first step is the
introduction, shown above the steps.

```markdown
Sensor box: printed PETG enclosure with the controller board.

## Check the printed parts
Remove supports from {{part:<id of the bottom half> qty=1}} and {{part:<id of the lid> qty=1}}.

![Bottom half](file:enclosure-bottom.stl)

## Insert the heat-set inserts
Press {{part:<id of the insert> qty=4}} into the corner bosses, soldering iron at 220 °C.

![Insert positions](file:inserts.jpg)
```

- **Parts** — `{{part:<component id> qty=<n>}}` names a warehouse item and the quantity used
  for **one** built unit (`qty` defaults to 1). Use **Insert part** above the editor to pick
  the item; it writes the token for you. A packet id, an identifier or the exact item name
  also work in place of the id.
- **Photos and 3D models** — upload files with **Photo / 3D model**, or drop or paste them
  into the editor; each is inserted as `![caption](file:<name>)`. Images are shown inline,
  3D models (**STL, 3MF, OBJ, GLB/glTF**) as an interactive preview: drag to rotate, scroll
  to zoom, right-drag to pan, with full-screen and download buttons.
- **Import .md / Download .md** load and save the guide as a Markdown file, so guides can be
  kept next to the CAD files in a repository.

The preview on the right shows the steps exactly as a build will, the material list for a
chosen number of units with current stock, and warnings for unknown parts or files that are
not uploaded.

**Output item** is the warehouse item a build produces. It defaults to the product's
**Warehouse item (finished product)**, set on the product card.

## Running a build

**New build** on a guide asks for the number of units and opens the build page. The build
keeps a copy of the guide as it was when it started, so later edits do not change it.

![Build with its material and steps, the first one done](../../img/assembly-build.webp)

The **Material** card above the steps lists what the build needs, what it has taken and
what is available. **Reserve** holds the parts of all pending steps in the chosen warehouse,
so other builds and BOMs see them as reserved; a step that is done or skipped, and a finished
or cancelled build, releases its hold. **Request missing parts** files purchase requests for
what the warehouse cannot cover (calling it again updates the open requests).

**Traveler PDF** in the header prints the build for the bench: material list, every step with
a checkbox, photos, who finished it and lines for handwritten notes.

For each step:

- **Done — take parts from stock** marks the step done and books its parts out of the
  warehouse (quantity per unit × units). The packet defaults to the oldest one with stock;
  you can choose another packet or a different quantity per part before confirming.
- **Skip** marks the step skipped without taking anything.
- **Reopen step** returns the step to *to do* and puts its parts back into their packets.
  The stock operation stays in the packet history, zeroed and marked *returned*.
- **Notes & photos** — every step has its own notes with attachments (measured values,
  problems, a photo of the result). The build as a whole has notes at the bottom.

## Finishing: the product goes into the warehouse

**Finish and book into warehouse** closes the build and creates a new packet of the output
item at the chosen storage position, with an *add* stock operation for the built quantity.
Its unit price is the material the build took from stock divided by the number of units, plus
the product's **Labour cost per unit** when it is set on the product card.
**Finish without stocking** closes the build without booking anything.

**Label** next to a booked output adds its packet to a print queue. A booked output can be **taken back** (the operation is zeroed); after that a finished
build can be reopened.

## PCB series end in the warehouse too

The **Finalize & Lock** tab of a working PCB series has a **Finished product into the
warehouse** panel with the same form: the boards are booked as the product's warehouse item,
priced at the material placed in the series per board. You can book in parts (for example
the boards that passed testing first) and take a booking back.

## MCP

`list_assembly_guides`, `get_assembly_guide` and `save_assembly_guide` let an AI assistant
read and write guides, for example to draft a guide from a parts list.
