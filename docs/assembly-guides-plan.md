# General assembly (Markdown guides) — plan

Production so far meant PCB assembly: a BOM series imported from a KiCad netlist, scanned
and placed part by part. This adds a second, general kind of production next to it — anything
assembled by hand following written instructions — and makes **both** end the same way: the
finished product is booked into the warehouse.

The PCB part is unchanged; the migration (`0015_assembly_guides_and_outputs`) only adds new
tables.

## Worked example: a 3D printed sensor box

Product *Sensor box* (folder *3D printed*), warehouse item *Sensor box, assembled*.

Warehouse items used: *Enclosure bottom, PETG (printed)*, *Enclosure lid, PETG (printed)*,
*Heat-set insert M3×5.7*, *Controller board rev B* (itself the output of a PCB series),
*Screw M3×8 DIN 912*.

Guide (`## ` = step, `{{part:…}}` = warehouse item per unit, `![…](file:…)` = photo or 3D):

```markdown
Sensor box: printed PETG enclosure with the controller board. Work on the heat-resistant mat.

## Check the printed parts
Remove supports and brim from {{part:<bottom id> qty=1}} and {{part:<lid id> qty=1}}.

![Bottom half — the four corner bosses take the inserts](file:enclosure-bottom.stl)

## Insert the heat-set inserts
Press {{part:<insert id> qty=4}} into the corner bosses, soldering iron at **220 °C**.

![Insert positions](file:inserts.jpg)

## Mount the board
Place {{part:<board id> qty=1}} with the USB connector towards the cut-out.

## Close the lid
Screw the lid on with {{part:<screw id> qty=4}}. Do not over-tighten — PETG cracks.
```

Flow: *New build* × 3 → each step *Done* takes 3×/12× parts from stock (packet selectable) →
notes and photos per step → *Finish and book into warehouse* → new packet of 3 × *Sensor box,
assembled* at *Finished goods*, priced at the material used per box.

Printed parts are ordinary warehouse items: printing a batch of halves is itself a build
(guide "Print enclosure bottom", output item the printed half), so print → assemble chains
naturally, as does PCB series → board in stock → box.

## Phase 1 — done in this change

| Area | What |
|------|------|
| Model | `AssemblyGuide` (Markdown, version, status, output item), `AssemblyGuideFile` (photos, STL/3MF/OBJ/GLB), `AssemblyRun` + `AssemblyRunStep` + `AssemblyRunPart` (snapshot of the guide at start), `ProductionOutput` (finished products booked by a run **or** a PCB series) |
| Parsing | `services/assembly.py`: `## ` steps (fenced code ignored), `{{part:<ref> qty=n}}` resolved by id / packet / identifier / name, warnings for unknown parts and missing files, material totals with stock |
| Stock | step *done* → one `remove` operation per part (chosen packet or FIFO); *reopen* zeroes it (same as PCB placement undo); *finish* → new packet + `add` operation, unit price = material cost / units; outputs can be taken back |
| PCB | `POST templates/<id>/stock-output/` and a panel on *Finalize & Lock*; booking in parts allowed |
| UI | product page card (guides, builds, *New build*), product warehouse item field, guide editor with live preview, part picker, drag/paste upload, .md import/export, build page with step cards, per-step notes (`production.assembly_step`), build notes, finish form |
| 3D | `ModelViewer` on three.js (lazy loaded): rotate, zoom, pan, reset, full screen, download |
| MCP | `list_assembly_guides`, `get_assembly_guide`, `save_assembly_guide` |
| Docs | `guide/production/assembly-guides.md` |

## Phase 2 — done

- Build reservations: a reserved open run holds the parts of its pending steps in its warehouse
  (`AssemblyReservationProvider`); material card with availability; *Request missing parts*.
- Build traveler PDF (`pdf_exports.build_traveler`), opened in the in-app viewer.
- *Label* action on booked outputs (print queue).

## Later — proposed next steps

1. **Reservations for builds.** Register a reservation provider for open runs (like
   `ProductionReservationProvider` for BOMs) so a planned build holds its material, and add
   *Request missing parts* from the material list (reuse `services/requests.py`).
2. **Build traveler PDF.** Steps, photos and part list printable for the bench, via the
   existing fpdf2 exports and the in-app PDF viewer; 3D models as a rendered still.
3. **Label for the produced packet.** Offer the print queue right after booking the output.
4. **Serial numbers / per-unit tracking.** Planned separately in
   [`serial-tracking-plan.md`](serial-tracking-plan.md) (phase 2 there covers production:
   serials of built units, consumed pieces as children, per-unit measurements).
5. **Required evidence on a step.** Flag a step as "needs photo" or "needs measured value";
   *Done* is blocked until the note exists.
6. **3D model from the warehouse item.** Use a component's document of type 3D model in
   `{{part:…}}` hover/preview, so a printed part shows its STL wherever it is used.
7. **Print files.** Attach 3MF/G-code to the guide that prints a part and, later, send it to
   a printer through the HW agent / plugin system (`printqueue.actions`).
8. **Guide versions.** Keep a history of guide edits and show the diff between the version a
   build used and the current one.
9. **Time tracking.** Start/finish time per step to estimate labour cost next to material.

## Open questions

- Should finishing a build with steps still to do be blocked instead of only warned?
- Is the output priced at material only, or should a labour rate per product be added?
- Do printed parts need their own "print job" object, or is a build of a "print" guide enough?
