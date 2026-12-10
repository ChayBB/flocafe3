# Mode C — Wi-Fi investigation

**Root cause of the shop Wi-Fi symptom remains unconfirmed.** The screenshot shows a Local Offline Mode setup that cannot serve the customer page: the gateway was listening on port `3010` over HTTP, the local ordering bundle was missing, and no branch domain was configured. DNS and certificate checks were waiting for a branch domain. The displayed IP is the address checked by that screen, not evidence of the customer SSID or the intended POS interface.

That setup explains why **Mode C cannot run in the configuration shown**. It cannot explain why a phone on Wi-Fi fails to open a sticker on the central Cloud host. The previous `503 POS_UNAVAILABLE` incident was a verified Cloud submission rejection caused by missing POS heartbeat under P0. It was separate from reaching the menu over Wi-Fi. A green order-admission or sync indicator in the screenshot does not verify browser reachability or an order reaching the kitchen.

| Candidate | Evidence and next check |
| --- | --- |
| DNS | No response collected from the failing phone. Compare A and AAAA on the customer SSID and mobile data. Record the actual resolver, Private DNS/DoH and VPN. |
| Internet connectivity | No matched WAN trace for the failing phone. Compare public QR HTML and menu GET on the same device over Wi-Fi and mobile data. |
| Router firewall | No ACL evidence. Confirm the routing path and approved guest access to the gateway on TCP 443. |
| AP isolation | No observed test on the customer SSID. Check whether that SSID reaches the gateway without exposing staff or printer ports. |
| IP conflict or stale address | No duplicate-address evidence. Compare current addresses, DHCP leases and the printed URL. |
| HTTPS/TLS | The screenshot confirms HTTP on 3010 and no local certificate result. The public Cloud certificate path is independent. |
| IPv4/IPv6 | No per-family trace from the affected network. Compare both families and ensure a public AAAA cannot defeat the chosen split DNS path. |
| API endpoint | Record whether DNS, TLS, HTML, assets or the read-only menu request fails. A status code from one step does not confirm the rest. |
| Cloud rate limit | No `429` or edge challenge captured for the Wi-Fi symptom. Capture HTTP status and time before attributing it to a shared public IP. |
| Application logic | The historical P0 refusal is evidence about order submission. Capture the stage and safe error code if submission fails again. |

Use a phone that reproduces the issue. Record the sticker host and URL shape with the table key redacted, time, SSID and failing stage. Take the same readings on 4G/5G. Read router settings for the True T626ProV2 only when the owner provides access. The supplied IPs, subnets and router model are reference values. There is insufficient evidence to attribute the failure to NAT loopback, IP conflict or the router. No checkout, DNS change, port scan or test order is needed to collect the initial evidence.
