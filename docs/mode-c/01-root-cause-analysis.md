# Mode C Phase 0: root cause analysis

Symptom reported: guests on shop Wi-Fi cannot open QR ordering.

**Status: root cause not confirmed.** At audit time the POS was off the shop network (Ethernet
unplugged, Wi-Fi on an iPhone hotspot, nothing on `:3001-3003`), so no packet-level test from the
shop Wi-Fi was possible. Each cause below is rated with the evidence available. None is blamed
without evidence. The field test at the end confirms or rules out each one in about 15 minutes.

## Which QR fails matters

The shop has two sticker types (see [00-existing-system-audit.md](00-existing-system-audit.md)):

- **Cloud sticker** `https://order.aiwittaya.com/#table=<uuid>`: needs the shop internet, the VPS
  and a fresh POS heartbeat.
- **LAN sticker** `http://<POS IP>:3003/server-standalone/?table=..&s=..`: needs a route from the
  phone to the printed IP, and never works on mobile data.

The first field step is to scan and note which URL opens.

## Cause by cause

| # | Cause | Evidence for | Evidence against | Rating |
| --- | --- | --- | --- | --- |
| 1 | **DNS** (Cloud sticker): router or ISP DNS fails for `order.aiwittaya.com` | Poll log `offline` errors (866) include DNS failures, but the POS uses the same DNS | Public DNS answers A and AAAA correctly | Possible during outages; test |
| 2 | **Internet down** (Cloud sticker) | 1,242 `offline` or `timeout` polls; outages of about an hour in evening service (2026-11-21 17:30-18:44, 2026-11-29 17:48-18:48) | Most of the time polls succeed | **Likely for intermittent failures.** Also blocks Mode A, because the Cloud answers `POS_UNAVAILABLE` |
| 3 | **Router firewall** between `192.168.1.0/24` and `192.168.123.0/24` (LAN sticker) | Two subnets exist; which one the sticker carries is uncertain | Staff use `192.168.1.35:3003` from mobile; 5 sticker joins reached `:3003` on 2026-12-06 | Possible only if stickers carry `192.168.123.3` |
| 4 | **AP / client isolation** on guest Wi-Fi (LAN sticker) | None | Sticker joins reached the POS on 2026-12-06 | Unlikely on the network those phones used; test on the customer SSID specifically |
| 5 | **IP conflict or IP change** (LAN sticker) | `getLocalIP()` decides the printed IP at print time. Wi-Fi scores 90, wired 70; two IPs on one wired adapter tie and fall back to adapter order. At audit time the PC was on `172.20.10.5`; a sticker printed in that state would carry an unreachable address | Ethernet DHCP is off, so the wired IPs themselves are stable | **Likely if any sticker was printed off-site or while on Wi-Fi.** Check the printed URLs |
| 6 | **HTTPS/TLS** | LAN sticker is plain `http`: browsers show "Not secure", and some in-app QR scanners refuse `http` | `crypto` fallbacks exist (`createPaymentIdempotencyKey`), so the page itself runs on `http` | Possible for specific scanner apps (LINE, some camera apps); test |
| 7 | **IPv4/IPv6** | Cloud has AAAA records; ISP gives IPv6 (`2001:44c8:...` seen) | A broken IPv6 path falls back to IPv4 (Happy Eyeballs) in modern browsers | Unlikely |
| 8 | **API endpoint** | None | The SPA uses relative same-origin paths; `curl` gets 200 over IPv4 and IPv6 | Unlikely |
| 9 | **Cloud rate limit** | All shop-Wi-Fi guests share one public IPv4 at the Cloud | The API has no per-IP limit on session or order routes; Cloudflare WAF and bot settings not inspected | Unlikely in the API; Cloudflare unknown |
| 10 | **App logic** | Cloud blocks new orders on `POS_UNAVAILABLE`, `STORE_ORDERING_CLOSED`, ordering hours, bill hold. The uncommitted `guest_order_access` gate starts each business day `CLOSED` once set. No Cloud order was applied from 2026-12-06 to 2026-12-08 | `guest_order_access` is not set in the live DB; the menu still opens in all these cases, only submission is blocked | Affects "cannot order", not "cannot open" |

"IP or NAT loopback" is not supported by evidence: the Cloud sticker never needs loopback (public
host, Cloudflare), and the LAN sticker uses a private address directly.

## Causes fixable without Mode C

1. **Pin the LAN sticker address.** Let staff choose the LAN address printed on stickers, or warn
   when several candidates exist and when the chosen one is not on the guest subnet. Then reprint.
   Files: `main/routes/tables.ts`, `main/server-state.ts`, the sticker settings UI.
2. **Hide staff data from guests.** Require Server App auth or a staff device token for
   `GET /api/auth/pin-users` (`main/server-app.ts:615`).
3. **Unstick the 53 `received` Cloud events** by reviewing or dismissing them in Settings, after
   checking whether any are real unserved orders.
4. **Internet resilience** (cause 2) is only solved by Mode C or a second uplink (for example a 4G
   router as WAN failover). A failover uplink is a hardware choice for the owner.

## Field test (no settings changed)

Run on a phone joined to the **customer** SSID, then repeat on 4G:

1. Scan one Cloud sticker and one LAN sticker; write down the exact URLs shown.
2. Open `http://192.168.1.35:3003/api/health` and `http://192.168.123.3:3003/api/health`.
3. Open `https://order.aiwittaya.com/` and note any certificate or Cloudflare challenge page.
4. Phone settings: Private DNS mode (Android), iCloud Private Relay (iOS), VPN on or off.
5. Note the phone's IP and gateway (Wi-Fi details) to confirm the subnet and whether a NAT AP sits
   between the phone and the POS.
6. On the POS: `ipconfig /all` with the cable plugged in, and the router's LAN, DHCP, DNS and
   wireless-isolation pages (read only).

Expected readings: step 2 fails for one IP only means cause 3 or 5; both fail means cause 4; step 3
fails while 2 passes means cause 1 or 2.
