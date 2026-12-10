# Printer setup

FloCafe prints receipts and kitchen order tickets from the desktop app. Configure printers in
**Settings > Printers**, then use **Test Print** before service.

> For how the print pipeline is put together, see
> [the printing architecture](architecture/printing.md). For validating a physical printer before
> you rely on it, see [testing printers](guides/testing-printers.md). For authoring compliance
> receipt templates that ship inside a signed tax pack, see
> [the compliance template contract](reference/print-templates-compliance.md).

## Connection types

| Type | Use it for | What you need |
| --- | --- | --- |
| Network | Receipt or kitchen printers on the local network | Printer IP address and port; most ESC/POS printers use port `9100` |
| USB / OS Queue | Direct USB printers and OS-managed print queues | A configured OS print queue (Windows Spooler, or CUPS via **System Settings > Printers & Scanners** on macOS including Mac App Store builds) |
| WebUSB | A browser-connected printer | A compatible browser and a user-selected device; the browser sends the print bytes |

Set the printer profile and printable columns to match the hardware (see
[printer profiles and paper width](#printer-profiles-and-paper-width)). The first configured printer
becomes the default; choose a different default in Settings when another printer should receive
ordinary receipts. Keep **Print Method** set to **ESCPOS (USB / Network Thermal Printer)** for
USB, Network, and WebUSB receipt printers; **Browser Print (any printer)** opens the browser print
dialog instead. If no hardware printer is configured, FloCafe falls back to system print when
printing bills.

Set **Text size** per printer to Normal, Large, or Extra large when printed text is hard to read.
It applies to the kitchen tickets, delivery slips, and bills sent to that printer across ESC/POS
(USB, Network, and WebUSB) and Browser Print. On ESC/POS, Large doubles the character height and
keeps the same number of characters per line, while Extra large doubles height and width so lines
hold half as many characters and wrap sooner; on Browser Print, Large and Extra large scale the
thermal receipt, kitchen-ticket, and delivery-slip font sizes and weights. Existing printers stay on
Normal, which prints as before.

Enable **Open cash drawer on checkout** on a receipt printer only when a till is connected to that
printer's drawer-kick port. When enabled, FloCafe appends the standard ESC/POS drawer pulse to
printed receipt jobs for that printer, and only for payment methods on the drawer's allowlist.

## Receipt logos

Upload a browser-supported image (PNG, JPEG, WebP, BMP, GIF, SVG, AVIF, or ICO, up to 5 MB) under
**Settings > General > Store Logo**. FloCafe trims surrounding margins, normalizes contrast, builds
a monochrome thermal preview alongside the uploaded logo, and enables **Store Logo** automatically
when you save. You can toggle **Store Logo** independently in **Settings > Printers > Bill Content**.
Browser bills center the logo above the business header. See the
[printing architecture](architecture/printing.md#receipt-logos) for the renderer details.

## Order number banners

In **Settings > Printers > Bill Content**, the **Large Bold Order Number** toggle controls whether
customer receipts and kitchen order tickets (KOT) print a prominent, bold order number banner
(`#<number>` on both customer receipts and KOTs) for order pickup and handover
verification. The toggle is enabled by default. Signed compliance-pack receipts omit the callout
banner even when the toggle is enabled. On KDS order cards (both Kanban and Tabs views), order
numbers are always displayed in prominent bold text to assist kitchen staff and expediters. See the
[printing architecture](architecture/printing.md#order-number-banners) for renderer layout and wrapping
details.

## Menu printing

From **Products** or **POS**, open **Print Menu** and choose a destination before printing:

- **Receipt printer** sends the menu to a configured printer. Choose the printer and its 58 mm or
  80 mm roll width.
- **Paper** opens the system print dialog for A4 or Letter paper.
- **PDF** saves a structured PDF through the desktop save dialog. In a browser, use **Save as PDF**
  in the system print dialog instead.
- **Publish to QR Menu** generates a customer-facing PDF and replaces the store's existing public
  Google Drive menu without changing its QR link.

Paper, PDF, and QR output support Mobile-First Cafe, Classic Bistro, and Standard templates plus an
optional product-photo toggle. The dialog also lets you filter which products and details appear.
The QR Menu tab in Settings can instead upload a custom PDF, pause or resume public sharing,
download a 1024 px QR PNG, and print an A5 tabletop card. See the
[printing architecture](architecture/printing.md#menu-catalog-printing) for how each destination is
rendered.

## Printer profiles and paper width

When adding or editing a printer in **Settings > Printers**, choose a **Printer Type / Profile** or
leave it on **Auto-detect from printer name**, and set the printable column width (`32`, `36`, `40`,
`42`, `44`, or `48` columns). Selecting a profile sets its default column width unless you override
it manually.
The `76mm Impact / Dot-Matrix (Epson TM-U220, Bixolon SRP-275)` profile (`escpos-impact-76`) uses
32-column text mode and omits bitmap logos, QR graphics, and raster bands.

When **Settings > Printers** detects OS queues that do not accept raw ESC/POS commands (such as Star
`TSP100` / `TSP143` / `SP700` / `mC-Print`, Epson `EcoTank` / `WorkForce` / `Stylus` inkjets, label
printers, and PDF queues), it marks them **Driver / Browser print only** and offers a **Use Browser
Print** button instead of adding them as raw thermal printers.

For the shipped profile table, profile resolution order, native code-page vs.
[raster printing](architecture/printing.md#raster-printing) capabilities, and
[financial-row refusal](architecture/printing.md#capabilities-and-refusal), see
[printer profiles](architecture/printing.md#printer-profiles).

## Margins and alignment

Choose the profile that matches the hardware first: the profile sets the print-head width and
resolution, and a wrong profile shifts and clips every print. For example, a Bixolon SRP-330 has a
512-dot, 180 DPI head, while the generic 80 mm profile assumes 576 dots at 203 DPI.

Open a saved printer in **Settings > Printers** and expand **Printer Calibration**. The
**Margins & alignment** group is stored per printer (`printer_paper_calibration`, keyed by printer
id), so changing one printer never moves another. It has these controls:

| Control | Range | Effect |
| --- | --- | --- |
| Left / Right margin | 0-10 mm | Blank paper kept on each side of the head |
| Top margin | 0-10 mm | Paper fed before the first line of each ticket |
| Shift whole page | -10 to +10 mm | Moves text, logo, QR code, rules, and totals together |
| Content alignment | Left / Centre / Right | Places narrower content inside the print area |

The **Paper feed and cut** group in the same card sets the end of each ticket:

| Control | Range | Effect |
| --- | --- | --- |
| Bottom margin | 0-10 mm | Paper fed once after the last line, before the feed and cut |
| Feed before cut | Default, or Custom 0-20 mm | Default keeps the printer's usual feed; Custom replaces it, and Custom 0 mm feeds nothing |
| Feed after cut | 0-20 mm | Paper fed after the cut; off while auto cut is off |
| Auto cut | On / Off | Off sends no cut; the usual or custom feed still runs |
| Cut mode | Full / Partial | Switches the cut command; until chosen, the profile's cut is used |

All values step by 0.5 mm. FloCafe converts millimetres to dots as `round(mm x DPI / 25.4)`. It
applies the horizontal values once, when it resolves the printer context: it pads images with blank
dots and indents text. It never sends a negative value to the printer, and it stops a shift at the
edge of the head. The vertical values use `ESC J` feeds when the job is sent; a custom feed
removes the renderer's `ESC d` before the cut, so the two never add up. Image and QR payloads,
including the QR quiet zone, pass through unchanged. Calibrations saved before the feed modes
existed read a positive feed as Custom and 0 as Default. The live preview draws the bottom margin,
both feeds, and the cut as a dashed line at 3 px per mm. Less than 10 mm before the cut shows a
warning to confirm with a test print. The store-wide bill
offset applies only until the printer has its own calibration. The bill logo offset still moves only
the logo.

**Print calibration test** prints a ruler page with edge and centre marks, the profile, and the
values on screen. It uses those values even before you save them. **Print preview** shows the same
page at actual size. The test creates no bill, order, or payment. The calibration applies to
ESC/POS jobs over USB and the network. WebUSB and browser-print jobs keep the store-wide bill
settings, and the feed and cut controls are disabled for them: the browser route follows the
Windows printer driver's feed and cut settings.

## Browser (Windows) printing calibration

When **Print method** is browser printing, bills go through the Windows print dialog and the
driver. The calibration card shows which route bills take, with a button to switch to ESC/POS. Its
**Printer Calibration V2** panel applies only to browser printing and uses the store-wide `bill_*`
settings:

| Control | Setting | Range | Effect |
| --- | --- | --- | --- |
| Actual print area | `bill_print_width_mm` | 40-72 mm | Content width on the driver page |
| Horizontal position | `bill_print_offset_mm` | -5 to +5 mm | Negative moves left; stops at the page edge |
| Print scale | `bill_print_scale_pct` | 80-120 % | Scales the bill inside the content width |
| Internal padding | `bill_print_padding_mm` | 0-5 mm | Space kept inside the content width on each side |
| Top offset | `bill_print_top_offset_mm` | 0-10 mm | Blank space above the bill |

The panel reads each Windows driver's page width, printable width, hard margins, and DPI through
`GET /api/printers/driver-geometry`, and matches the printer by device name or by the queue on its
IP address. It shows the paper margins and the effective offset, and warns when the content runs
past the printable width or when an offset cannot be applied at the chosen width. The bill page is
the driver's printable width in CSS millimetres. DPI is shown for reference only, because the
browser path does not convert to dots.

**Test profiles A, B, and C** print the calibration pattern at 66 mm / 0 mm, 68 mm / -2 mm, and
68 mm / -1 mm. The pattern prints through the same browser path as bills and is never scaled. It
contains a millimetre ruler, boxes 60-72 mm wide with L and R marks, a centre line, a 50 mm reference
line, Thai text, a price column, and a test QR code. **Print sample receipt** prints a made-up bill
whose QR code encodes test text, not a payment. The **calibration wizard** takes the measured
reference line and the paper margins beside the widest complete box, and suggests a scale, offset,
and content width. It applies them to the form only after you confirm.

Every numeric control is a stepper: type a value, use the arrow keys, or press − and +. Out-of-range
input shows the allowed range and is not applied. Print geometry and receipt appearance sit side by
side on wide screens; scale, padding, and top offset are under **Advanced**. The action bar at the
bottom of the card shows unsaved changes. **Save settings** stores the store-wide values,
**Restore** returns to the values from when the card opened, and **Test print** prints the sample
receipt with the values on screen.

## Shop name and bill header layout

The calibration card can replace the built-in header with a configured one, stored as one JSON
setting, `bill_header_layout`. When the setting is empty, bills print the built-in header unchanged.
Turning the layout on starts from the suggested design; nothing is stored until you save.

- **Shop / branch name**: font size, weight, alignment, horizontal offset, and spacing after the
  logo. The name comes from the store's business name.
- **Bill header**: a table box beside the order number, invoice number, and date. The box has its
  own label and number sizes, number weight, frame width and height, border on or off, border
  thickness, corner radius, and inner padding. The order, invoice, and date lines have their own
  sizes and weights, line spacing, and gap from the box. The whole group has a horizontal offset,
  top and bottom spacing, and alignment.

The suggested design is a 12 pt bold centred name with no extra spacing after the logo, a
14 x 22 mm frame with a 0.3 mm border and 2 mm corners, a 22 pt bold table number under a 9 pt label,
a 9 pt bold order number, 8 pt invoice and date lines, and a 2 mm gap. The live preview uses the
calibrated content width. The card estimates the header width as frame width + gap + the widest
information line, plus the group offset, and warns when it exceeds the content width or when the
table name is wider than the frame. Order and invoice numbers are never truncated; on paper they
wrap to another line.

On browser printing the header is drawn in CSS millimetres and points. On ESC/POS, a printer whose
profile supports raster images prints the name and the header group as image bands with the classic
bill template. Native ESC/POS text mode has no point sizes, frames, or rounded corners, so text-only
printers, other templates, and a failed raster render print the built-in text header. Bills without
a table keep the built-in header. The ESC/POS paper calibration and the browser calibration stay
separate.

## Arabic-script text

In **Settings > Printers**, enable **Printer supports Arabic/Persian shaping** only for a thermal
printer whose firmware performs Arabic-script contextual shaping and bidirectional ordering for
Arabic, Persian, or Urdu text. With this setting enabled, receipt, tax-bill, and kitchen-ticket
lines containing those scripts are sent to the printer for it to shape. The setting is off by
default, which is correct for generic ESC/POS hardware.

A validated printer profile may also enable the capability-gated raster path, which uses an
isolated Chromium renderer and bundled local fonts for content the printer cannot shape itself.
Profile capability is what enables it; a locale never does.

When neither firmware shaping nor raster rendering is available, unsupported non-financial text is
skipped with a warning and an unsupported financial row refuses the receipt before transport; see
[capabilities and refusal](architecture/printing.md#capabilities-and-refusal).

## Receipt and kitchen-ticket languages

Receipt labels (invoice title, bill number, date, totals, payment methods) and kitchen-ticket labels
are resolved from the tenant's language configuration. During authenticated POS and KDS bootstrap,
FloCafe loads the receipt and kitchen-ticket policies and their selected locale bundles before any
first print resolves labels, so the first print does not depend on visiting Settings or racing
session startup. If a bundle cannot load, the app surfaces an actionable error and the print
warning reports any English fallback explicitly.

- **Receipts** on the document-driven thermal and browser paths follow the tenant **language**
  setting combined with the stored `bill_language_policy`.
- **Kitchen tickets** resolve their label language independently through the stored
  `kot_language_policy`, across the backend, browser, and WebUSB paths.
- **Tax bills** on the legacy WebUSB print-test path use the resolved print language for labels.
- On policy-aware paths, an invalid or missing policy value falls back to the store language.
  Printing never fails because of a malformed policy.

The language and fallback contracts are in [the printing architecture](architecture/printing.md).
Language-specific script and print constraints are in the
[translation terminology reference](reference/translation-terminology.md).

## Kitchen printing

FloCafe can print kitchen order tickets to the default printer or route items to configured kitchen
stations. Configure stations under **Settings > Operations > Kitchen Stations**, whether or not KDS
is enabled. Each category can belong to only one active station, and the station editor separates
categories selected for the current station, categories still available, and categories assigned
elsewhere, with an **All categories (including new ones)** toggle (`category_ids: []`,
`all_categories: 1`) when no specific categories are selected. Unticking it with no categories
selected (`all_categories: 0`) makes a station that takes no food tickets. Selecting a category from
another station moves it to the current station when saved. Each station maps its categories to any configured FloCafe printer, and `routeItemsToStations` in
`main/routes/printers.ts` resolves each item's station in precedence order: first an active station
explicitly assigned to the item's category/subcategory, second an active station assigned to the
item's parent category, and third the first active unrestricted station (`category_ids: []` with
`all_categories` not 0) with a configured non-WebUSB printer.

A station can be assigned to any active staff accounts. A station with **Bills and receipts**
(`prints_bills: 1`) and a non-WebUSB printer receives the bills and receipts printed through
`POST /api/printers/print-bill` by the staff assigned to it; other staff keep the default printer.
Owners and managers with KDS access are narrowed to their assigned stations on KDS, and an
unrestricted station (all categories) stays unrestricted on KDS while a station with no food
categories shows no food there; see
[KDS category and station scoping](reference/api.md#kds-category-and-station-scoping). A Chef
account can be linked to one or more stations from the Staff form, and a chef created without a
station remains unrestricted by station.

Items that do not match an explicit category station, an inherited parent category station, or an
unrestricted station with a printer use the read-only **DEFAULT > Printer Name** route shown with
the station list, and print on the default kitchen printer.

A station's printer can be set to **Don't print, show on KDS** (`kds_only`). Such a station still
takes the items of its categories, so they show on its kitchen display, but no kitchen ticket
prints for them. The station printer list offers only printers marked for KOT.

KOT printing can be disabled for the business. When it is disabled, neither automatic nor manual KOT
print requests are sent.

Each printer records what it is used for (`prints_kot`, `prints_bill`; at least one, both by
default). The printer form shows KOT settings only for a KOT printer and printer calibration only
for a cashier printer. These flags shape the settings form only; kitchen routing and the default
bill printer are unchanged.

A KOT printer's form shows a **Kitchen ticket (KOT)** panel with two modes. **General**, the
default, prints the built-in kitchen ticket and shows the buzzer, **Print layout**, and paper
settings as they were before. **Print layout** (`kot_print_layout`) chooses whether a kitchen
ticket holds every item sent together (`combined`, the default) or each menu line prints on its own
ticket (`separate`). Items from different orders never share a ticket. These controls save with the
printer form or their own save button.

**Advanced** (available once the printer is saved) prints with the printer's own layout and shows
six sections: **Preset**, **Font size**, **Ticket layout** (which also holds **Print layout**),
**Information shown**, **Buzzer**, and **Paper and margins**, beside a live preview of a sample
order. Switching mode takes effect at once and never deletes the layout: General only switches it
off (`active: false`), and switching back restores it. Presets **A - Compact**,
**B - Standard**, and **C - Large**, or **Custom**, set font sizes for the table, item names,
quantities, notes and options, and details (in screen pixels at 96 per inch, converted to the
printer's resolution), plus spacing, separators, footer lines, the quantity position and format,
the note style, and which header details print. Item names, quantities, notes, options, and order
notes always print. **Ticket layout > Items** can merge identical lines (same options and notes)
into one with the summed quantity, and sort items by menu category with optional category
headings; uncategorized items print last under "Other". **Information shown** also controls two
banners: "Add-on order #N" on tickets for items sent after the first round of the order (items
created within 5 seconds of each other count as one round), and "Reprint" when every item on the
ticket already printed on that station since the app started (tracked in memory for 12 hours).
Change tickets for cancelled or takeaway items never show these banners.

The preview estimates the paper length and warns when text is too large for the head; **Compare
paper** estimates the length of the current sample with the built-in ticket and presets A, B, and
C. **Save ticket** stores the layout for that printer only (`printer_kot_layout`, keyed by printer
id); **Reset to standard** returns the form to preset B, and **Test print** prints the sample order
with the unsaved values without creating an order. Under **Template**, a layout can be
copied from another KOT printer, exported to a JSON file, or imported from one; these change the
form only until **Save ticket**. A layout applies to ESC/POS
kitchen tickets over USB and the network; the browser and WebUSB paths keep the built-in ticket,
and the panel says so for a WebUSB printer or a browser terminal set to Browser Print.
On a printer without raster support, sizes round to normal or double height and boxed or
white-on-black notes print bold.

The backend sends jobs to each printer one at a time, in the order they arrive, with a short pause
between them (`main/printers/print-queue.ts`). A printer is identified by its IP address and port,
or by its OS queue name. Jobs for different printers do not wait for each other, a failed job does
not hold up the next one, and more than five jobs waiting for one printer is logged.

A kitchen ticket that fails to print raises an alert on every kitchen display (read aloud by table,
never by order number) and a red card on every
POS page for staff who can print, naming the table (or order) and station. **Reprint** sends that
station's ticket again; **Dismiss** removes the card. The card also clears itself once a later
ticket for that order and station prints. The list is kept in memory and starts empty after a
restart. Tickets printed from the browser or WebUSB path report their failure only on that device.

## Troubleshooting

### Quick checks

1. Use **Settings > Printers > Test Print** to verify printer connectivity before live service.
2. Keep FloCafe's local API and network printers confined to your private business network. The
   plain-HTTP local API is unencrypted; see
   [authentication and authorization](architecture/authentication-and-authorization.md).

### Adding a printer manually

A printer's **Printer Name** is a free label for what it does, such as "Isan kitchen" or "Drinks
bar". For a USB / OS-queue printer, **Printer on this computer** picks the OS queue it sends to,
from the same detection FloCafe uses; it is stored as `device_name`. FloCafe dispatches the job by
sending that exact queue name to the OS (see [Transports](architecture/printing.md#transports)). There is no fuzzy matching. A printer saved without a `device_name` sends to its
**Printer Name**.

- On macOS and Linux, the CUPS queue name can differ from the display name shown in system
  settings, because spaces are sometimes replaced with underscores. Check the exact queue name with
  `lpstat -p`.
- On Windows, check **Settings > Printers & scanners** for the exact printer name, including a
  suffix like `(Copy 1)`.
- If you rename or reinstall the printer at the OS level, its queue identifier can change. Re-add or
  edit the printer in FloCafe with the new name.

### Network printers

- Confirm the FloCafe machine can reach the printer on the trusted local business network.
- Verify the printer's IP address has not changed. Check your router's DHCP lease table, or configure
  a static IP or DHCP reservation.
- Verify the configured port. The default for ESC/POS printers is `9100`.

### Windows USB and spooler printers

FloCafe sends raw ESC/POS byte streams directly to the Windows print queue, bypassing the printer
driver. This requires the queue's print processor to be set to `winprint` with datatype `RAW`.

Manufacturer driver packages often install GDI graphics drivers that register proprietary print
processors or reject raw byte streams. If prints fail or come out garbled:

1. Right-click the printer in Windows, open **Printer Properties > Advanced**, and confirm the
   print processor is `winprint` with datatype `RAW`.
2. If issues persist, reinstall the printer using the Windows built-in **Generic / Text Only**
   driver, or the manufacturer's dedicated raw ESC/POS mode.
3. Re-select the printer in FloCafe's printer settings, because renaming or reinstalling changes
   the stored queue identifier.

### macOS and Linux CUPS printers

- On macOS (including the Mac App Store build), USB receipt printers must first be added in
  **System Settings > Printers & Scanners** before FloCafe can detect or print to them. Connect the
  USB printer, click **Add Printer, Scanner, or Fax...**, and select the manufacturer's driver or a
  generic queue (**Generic PostScript Printer** or **Generic PCL Printer**); FloCafe sends raw
  ESC/POS bytes through CUPS and bypasses macOS page filters (see
  [Transports](architecture/printing.md#transports)). Once the queue is added in macOS, click
  **Detect** in **Settings > Printers** and select the detected queue so the printer name in FloCafe
  matches the CUPS queue name.
- When no matching CUPS queue exists (for example, before the USB printer is added in **System
  Settings > Printers & Scanners** or when a manual name does not match the CUPS queue identifier),
  CUPS returns `client-error-not-found` (`0x0406`) and FloCafe reports `Printer queue "<name>" was
  not found in macOS Printers & Scanners` (`failureClass: not_configured`).
- If a printer was unplugged, the CUPS print queue may be in a disabled or paused state. Re-enable
  the queue in your operating system printer settings; FloCafe resumes sending print jobs once the
  queue is active.
- For Linux USB permissions, ensure your user account is in the `lp` group. See
  [Linux installation and support](linux.md#printing).

### Bluetooth and OS-paired printers

FloCafe does not manage standalone Bluetooth RFCOMM transport or discovery. To use a Bluetooth
receipt printer, pair the device in your operating system so it registers as an active printer queue
through CUPS on macOS and Linux, or the Windows Print Spooler. FloCafe detects and dispatches print
jobs through that OS-managed queue.

### WebUSB printers

WebUSB printers are paired through the POS toolbar's **Connect** button, in the desktop app or in a
supported browser. The saved printer entry retains formatting preferences, but browser permissions,
or Electron permissions in the desktop app, control physical device access. If more than one matching
USB device is connected at once, the desktop app connects to the first one it finds, so a single USB
thermal printer per terminal is the supported configuration. In a browser, the last connected
printer is re-attached on reload and when it is plugged back in; with no remembered printer it
reconnects only if exactly one granted device exists. In a browser terminal, a WebUSB printer connected
in that browser takes priority over the host's configured printer for receipts and delivery slips.
These local prints do not send the cash drawer pulse. Kitchen tickets keep using the host's printers
and kitchen stations, and the desktop app always uses the host's printers.
If the printer is not detected after a fresh install or a permissions reset, click **Connect** again
to re-grant access.

Browsers expose WebUSB only on secure origins (HTTPS or `localhost`). A terminal reaches the host
over HTTPS through **Settings > Server App > Secure Network**, which shows the HTTPS address (for
example `https://flo.local`, with the numeric address as a fallback). Each terminal must trust the
FloCafe certificate once, by following the setup guide at `/trust`; no browser flag is needed and you
should not click through a certificate warning. Sessions, print settings, and USB permissions are
stored per origin, so `localhost`, the host's IP address, its `.local` name, and the HTTP and HTTPS
forms of each are separate sessions: grant the printer again after you move a terminal to the HTTPS
address, and again if the host's IP address changes and the terminal uses the numeric address.
Network thermal printers on port `9100` are unrelated to the HTTPS ports.

On Windows, a printer whose vendor driver owns the USB interface cannot be claimed by the browser;
switch it to the WinUSB driver.

### Browser Print

Browser Print shows the browser's print dialog for each job. Start Chrome with `--kiosk-printing`
to print silently to the default printer. If the popup is blocked, bills fall back to a hidden
in-page frame, and popup windows close after printing.

### Diagnostic logs

If printing still fails:

1. Open **Help > Open Logs Folder**, or check `main.log`.
2. Search for lines starting with `[Printer]` around the time of the failure to find the exact error
   code or stage (for example, `[Printer] IPP print queued for "<name>" (job <id>)` or
   `[Printer] IPP print failed for "<name>"`). On macOS and Linux, also check `/var/log/cups/error_log`
   and `/var/log/cups/access_log` for CUPS daemon diagnostics.
3. If you are opening an issue, include the `[Printer]` log snippet, your OS, printer make and model,
   connection type, and paper width.

## API

The printer endpoints are in the [API reference](reference/api.md). They cover configured printers,
detection, supported profiles, test printing, receipt printing, and kitchen tickets.
