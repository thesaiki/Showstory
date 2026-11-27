# Staging (web-only test)

One Akamai server in Toronto runs PostgreSQL + PostGIS, the API (which also serves the web
app) and Caddy for HTTPS. It is created through the Linode API only: no SSH port is opened.

| Piece | Where | Cost (Akamai price list, 2026-11-27) |
|---|---|---|
| Server `showstory-staging`, 2 GB, Ubuntu 24.04 | `ca-central` (Toronto) | US$12/month |
| Firewall: inbound 80 + 443 only | — | free |
| Object Storage bucket with the app package (no personal data) | `us-ord` (Chicago); Object Storage isn't offered in Toronto | US$5/month base charge |

## Steps

```sh
deploy/staging/build-bundle.sh            # web app + API bundle -> deploy/staging/out/
deploy/staging/provision.sh plan          # dry run: what will be created, cost, token check
deploy/staging/provision.sh up --yes      # create (only after the owner approves the plan)
deploy/staging/provision.sh status
deploy/staging/provision.sh down --yes    # delete server and firewall
```

The site comes up at `https://<ip-with-dashes>.ip.linodeusercontent.com` about five minutes
after `up`. If Let's Encrypt can't issue a certificate for that name, point a subdomain at
the server and set `SITE_ADDRESS_OVERRIDE` in `deploy.env`.

Test accounts: `realtor@showingstory.test`, `alex@showingstory.test`, `sam@showingstory.test`.
They sign in with a staging-only code, generated at `up` and kept in `out/state.json`
(git-ignored). Real email addresses never receive it, and the API refuses to start with a
test code in production.

## Token

A Linode personal access token with Read/Write on Linodes, Firewalls and Object Storage and
Read on Events, stored as a network secret for `api.linode.com` (Authorization: Bearer).

Upgrading staging means rebuilding the server (`down`, then `up`). Staging holds seeded test
data only, and the seed runs again on boot.
