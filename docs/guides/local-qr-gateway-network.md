# Setting up the shop network for local QR ordering

The local QR gateway lets guests on the shop Wi-Fi order from the table QR code when the internet is
down. The QR code always opens the branch domain, `https://qr-<code>.aiwittaya.com`. On mobile data
that name resolves to the Cloud. On the shop Wi-Fi the shop's DNS answers with the POS PC's address,
and the phone talks to the gateway on that PC instead. The phone loads the same ordering page and
places orders the same way on both paths.

This guide is the procedure for preparing the router and the POS PC. The gateway itself is
`main/local-qr-gateway.ts`; the checks the app runs are in
`main/lib/local-qr-gateway-self-check.ts`.

## Before you start

You need:

- A branch domain. It is assigned in the Cloud. Until it exists, **Settings > Local Offline Mode**
  shows no QR ordering domain, and the table QR codes keep using the central Cloud domain.
- The Cloud QR connector paired and online once, so the POS can request the branch certificate.
- A router whose DNS you can edit, or a local DNS server (for example Pi-hole or AdGuard Home) that
  the router hands out to Wi-Fi clients.
- An installed FloCafe build that includes the guest ordering page. A build made without
  `npm run build:local-ordering` has no page, and the settings page says so.

## 1. Give the POS PC a fixed address

The DNS record points at one address. If the PC's address changes, guests on the Wi-Fi can no longer
reach it.

1. In the router's DHCP settings, add a reservation for the POS PC's network adapter. If the router
   has no reservations, set a static IPv4 address on the PC outside the DHCP pool.
2. Open **Settings > Local Offline Mode**. **Local gateway IP** shows the address FloCafe uses. Other
   addresses of the PC are listed under it. Use the one on the guest Wi-Fi's network.

Guests' phones must reach the POS PC on TCP 443. Many routers block a guest Wi-Fi from the staff
network entirely; allow TCP 443 from the guest network to the POS PC, as in
[step 8](#8-keep-guests-away-from-staff-ports).

## 2. Make Windows accept connections from the Wi-Fi

The installer adds two program-scoped inbound firewall rules for FloCafe, limited to the **Private**
network profile and the local subnet:

| Rule | Ports |
| --- | --- |
| `FloCafe Secure Network` | `443`, `3441-3470` |
| `FloCafe LAN` | `3001-3012` |

Both the production gateway port (`443`) and the default test port (`3010`) are covered.

- Set the PC's Wi-Fi or Ethernet connection to **Private** in Windows network settings. On a
  **Public** network the rules do not apply and phones cannot connect.
- If the rules are missing, use the firewall repair in **Settings > Secure Network**, which recreates
  them with administrator approval.

## 3. Turn on the gateway on port 443

1. In **Settings > Local Offline Mode**, set the gateway **On** and the port to `443`, then save.
2. The QR link opens port 443, so any other port works only for testing on a PC or a phone where you
   type the port into the address.
3. Secure Network normally uses port 443 for the POS screen. When the gateway is set to 443,
   Secure Network starts on another port in its range instead. If the status says port 443 is in
   use, restart FloCafe so Secure Network starts on its other port.

## 4. Get the branch certificate

Phones open the branch domain over HTTPS and accept only a publicly trusted certificate for it.

1. With the internet working, press **Request or check certificate**.
2. The POS creates the key itself and sends only a certificate request to the Cloud. The private key
   stays on the PC, encrypted with Windows secure storage. If Windows secure storage is unavailable,
   the settings page shows an error and no certificate is stored.
3. The Cloud issues the certificate within a few minutes. The POS checks every minute while a request
   is pending, installs the certificate, and restarts the gateway on HTTPS.
4. The POS renews the certificate on its own 30 days before it expires, whenever it is online. A shop
   that stays offline for a long time must come online before the certificate expires, or phones
   stop trusting the gateway.

Until a certificate is installed the gateway answers over plain HTTP, which phones opening the QR
link do not use.

## 5. Point the branch domain at the POS PC in the shop DNS

Add a local DNS record on the router or the local DNS server that the Wi-Fi hands out:

| Name | Type | Value |
| --- | --- | --- |
| `qr-<code>.aiwittaya.com` (the domain shown in settings) | `A` | the POS PC's fixed address |

Example: for the domain `qr-siam.aiwittaya.com` and a POS PC at `192.168.1.35`, the record is
`qr-siam.aiwittaya.com A 192.168.1.35`.

Router menus name this "Static DNS", "Local DNS", "Host override", or "DNS rewrite". Add only that one
name. Do not override `aiwittaya.com` or other names under it.

Check these router settings too:

- **DNS rebinding protection.** Many routers drop public names that answer with a private address.
  Allow the branch domain in the rebinding exception list, or the record is ignored.
- **DHCP DNS server.** The router must hand itself, or your local DNS server, to Wi-Fi clients. If it
  hands out a public resolver such as `8.8.8.8`, phones never see the local record.

Phones with a private DNS setting (Android Private DNS, iCloud Private Relay, a browser's secure DNS)
ask a public resolver and ignore the shop record. While the internet works they order through the
Cloud. During an outage they cannot reach the gateway until that setting is turned off.

## 6. Run the self-check

Press **Run self-check** in **Settings > Local Offline Mode**. Run it on the POS PC after any router
or DNS change. Each step shows a tick, a warning, a cross, or a dash when it was skipped because an
earlier step is missing.

| Step | Passes when | When it fails |
| --- | --- | --- |
| Gateway | The gateway is listening | It is off, or the port is in use |
| Ordering page | The guest page is installed | Install a build that includes the page |
| Port | The port is 443 | Any other port warns: only for testing |
| Branch domain | The Cloud has assigned one | Ask for the branch domain |
| Shop DNS | The domain resolves only to this PC's addresses | Fix the DNS record, rebinding protection, or the DHCP DNS server |
| Certificate | A certificate for the domain is installed, more than 14 days from expiry | Request it while online; near expiry it warns |
| Connection as a phone | An HTTPS request to the PC's LAN address with the branch domain gets the installed certificate, and the certificate is publicly trusted | See the message: not answering, HTTP only, another program's certificate, or not trusted |
| Guest ordering | Guest QR ordering is on and the store is open | Turn on guest QR ordering or open the store |
| Cloud sync | The Cloud accepts orders taken over the Wi-Fi | Publish the menu once while online, or check rejected orders |

The self-check runs on the POS PC itself, so it uses the PC's DNS and cannot see a firewall or client
isolation between a phone and the PC. Its DNS step resolves the domain with the PC's own resolver:
set the PC to use the same DNS server as the Wi-Fi, or the result may differ from what phones get.

## 7. Test with a phone

1. Connect a phone to the shop Wi-Fi with mobile data turned off.
2. Scan a table QR code. The ordering page opens without a certificate warning.
3. Place a test order and confirm it reaches the POS and the kitchen.
4. Unplug the shop's internet line and repeat. The order still reaches the POS.
5. Reconnect the internet. Orders taken over the Wi-Fi are sent to the Cloud in the background; the
   **Cloud sync** behaviour in settings shows how many are waiting.

## 8. Keep guests away from staff ports

Staff devices use the POS (`:3001` and Secure Network), the KDS (`:3002`), and the Server App
(`:3003`). Guests need only the gateway on `443`. Separate them in two layers.

**In FloCafe:**

1. In **Settings > Local Offline Mode**, turn on **Guests on the Wi-Fi order through the gateway
   only**. The Server App then answers its guest API (`/api/guest/...`) and the guest table page
   with `404`, while staff sign-in and ordering on `:3003` keep working. Old LAN table stickers that
   point at `:3003` and the QR relay stop working, so reprint stickers from the branch domain first.
2. Pair each staff phone, tablet, and KDS screen once in **Settings > Trusted staff devices**, or sign
   in on it with a password. Devices that are not paired never see the staff list and cannot use PIN
   or staff-code sign-in, so a guest on the same Wi-Fi cannot pick a staff name and guess a PIN.

**On the router:**

1. Put guests on their own Wi-Fi name (guest SSID) with **client isolation** on, so guests' phones
   cannot reach each other.
2. Put staff devices and the POS PC on the staff Wi-Fi or wired network.
3. Add a firewall rule (ACL) from the guest network to the POS PC that allows only TCP `443`, and
   allows guests out to the internet. Block every other port from the guest network to the POS PC and
   to the staff network, including `3001-3012` and `3441-3470`.
4. Allow DNS from the guest network to the router or the local DNS server, so guests still get the
   branch domain record.

Example, for a guest network `192.168.20.0/24` and a POS PC at `192.168.1.35`:

| Order | From | To | Port | Action |
| --- | --- | --- | --- | --- |
| 1 | `192.168.20.0/24` | `192.168.1.35` | TCP `443` | Allow |
| 2 | `192.168.20.0/24` | router | UDP and TCP `53` | Allow |
| 3 | `192.168.20.0/24` | `192.168.1.0/24` | any | Block |
| 4 | `192.168.20.0/24` | internet | any | Allow |

With a guest network on another subnet, the installer's firewall rules (limited to the local subnet)
do not admit guests to the POS PC. Add an inbound Windows rule for TCP `443` from the guest subnet, or
place the gateway on the network the guests use.

## Failure behaviour

- If the gateway cannot start, FloCafe keeps running. The settings page shows the error, and guests
  on the Wi-Fi cannot order until it is fixed. Guests on mobile data still order through the Cloud
  while the internet works.
- If the store is closed or guest ordering is paused, the gateway refuses orders the same way the
  Cloud does.
- A guest who resubmits an order after switching between Wi-Fi and mobile data does not create a
  second order, as long as the POS menu still matches the menu last published to the Cloud.
