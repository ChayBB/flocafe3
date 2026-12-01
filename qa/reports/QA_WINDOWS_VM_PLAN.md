# Windows desktop and hardware QA design

Use a disposable Windows guest or a separate dedicated QA computer for packaged Electron
behavior and Windows-specific restore and upgrade evidence. No VM was created or configured.
The observed host had 2.4 GiB free RAM and 40.0 GiB free disk. These observations do not
establish headroom for a guest and retained snapshots.

## Desktop lane

- Create separate synthetic Windows and FloCafe accounts. Use a clean guest baseline and a
  disposable SQLite profile. Do not attach production data directories or enable shared
  production folders, credentials, printer redirection or guest access to restaurant LAN.
- Restrict the guest network to an isolated QA segment and explicitly authorized mock endpoints.
  Stage the installer and fixtures as reviewed QA artifacts. Permit package/update access only
  via an isolated fixture for updater verification.
- Use a QA-only print driver or queue for spooler checks. Use test payment records, disable
  customer notifications, and keep production Connector identities absent.
- Preserve a clean snapshot and a separate synthetic pre-upgrade snapshot. Verify controlled
  rollback, installed version, chosen user-data path, backup integrity, and reboot behavior.
  If a dedicated test computer lacks snapshot support, keep rebuildable images and verify restore.

## Hardware and UAT lanes

Attach only QA-labeled printers, the test cash drawer and the test speaker or KDS station.
Use designated Windows drivers and queues for physical feed, cut, drawer pulses and TTS/audio
evidence. Use separate QA Wi-Fi for physical iPhone and Android browser, orientation and QR scan
cases. Record device model, platform, driver version and route without customer information.

Eight cases have Windows VM as the primary lane, four have hardware bench, and three have
manual UAT. The existing workbook upgrade case covers Windows installer and migration behavior.
A dedicated updater scenario and a standalone Windows driver/spooler lifecycle case are
coverage gaps. Leave the 204 existing case IDs and priorities intact.
