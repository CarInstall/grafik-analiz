# Binance static-egress proxy (test branch)

This is a restricted relay for Binance USD-M Futures API traffic. Deploy it on a VPS with a provider-assigned static public IPv4. A temporary/ephemeral VM address is not sufficient.

## Security
- Bearer-token authentication; token must be at least 32 characters.
- Hard-coded upstream host: fapi.binance.com.
- Only /fapi/v1/* and /fapi/v2/* paths are accepted.
- Not a general-purpose URL proxy.
- Do not enable withdrawals. Do not put API Secret on this VPS.

## Deploy
1. Create a Linux VPS and reserve/attach a static public IPv4.
2. Install Docker and copy this directory to the VPS.
3. Copy .env.example to .env and set a unique random PROXY_TOKEN.
4. Build and run:
   docker build -t grafik-binance-egress .
   docker run -d --restart unless-stopped --name grafik-binance-egress --env-file .env -p 127.0.0.1:8788:8788 grafik-binance-egress
5. Put Nginx or Caddy with HTTPS in front of localhost:8788. Never expose plain HTTP. Add rate limiting and firewall rules.
6. Confirm the VPS outbound IPv4 matches the reserved static IP shown in the provider console.
7. Only then consider adding that IP to Binance API Management, after Binance confirms API access is permitted for the account and location.

## Worker integration (next step)
After the VPS is provisioned, configure Worker secrets:
- BINANCE_EGRESS_PROXY_URL=https://YOUR_PROXY_HOST/proxy
- BINANCE_EGRESS_PROXY_TOKEN=<same value as PROXY_TOKEN>

The Worker integration is not yet connected. This folder alone does not route requests through the VPS. The current OKX -> Bybit -> Gate.io -> Binance order remains unchanged. The API Secret must remain in Worker secrets; only the API Key may be forwarded to Binance.
