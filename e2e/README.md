# Browser walkthrough

Drives the web build as the seeded test realtor (laptop size) and test buyer (iPhone 13):
sign in, paste-import a listing, add must-haves and weights, capture a showing, view the ranking.

```sh
# 1. database with test users
DATABASE_URL=postgres://postgres:postgres@localhost:5432/showstory_dev pnpm --filter @showstory/api seed
# 2. API, logging to a file the script reads sign-in codes from
mkdir -p /tmp/ss-e2e
DATABASE_URL=... JWT_SECRET=$(openssl rand -hex 32) CORS_ORIGINS=http://localhost:8081 \
  pnpm --filter @showstory/api start > /tmp/ss-e2e/api.log 2>&1 &
# 3. web build, served as a single-page app on :8081
(cd apps/mobile && EXPO_PUBLIC_API_URL=http://localhost:3000 pnpm build:web)
node e2e/serve-spa.mjs "$PWD/apps/mobile/dist" &
# 4. walk through; screenshots land in /tmp/ss-e2e
node e2e/walkthrough.cjs /tmp/ss-e2e
```

Run it on a fresh seed: the script shares 42 Willow Road and adds criteria, so a second run finds them already there.
