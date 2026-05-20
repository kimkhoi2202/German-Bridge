# Champion Worker Operations

Production topology:

1. `germanbridge.app` runs on Vercel.
2. The Vercel app talks to Convex production.
3. Convex production calls `CHAMPION_BOT_WORKER_URL` for champion bot turns.
4. The normal production worker is Fly app `german-bridge-bot-worker`.

Vercel does not need to change when testing local hardware. The switch happens in Convex production environment variables.

## Check Current Worker

```bash
pnpm champion:worker:status
```

This prints the current Convex production worker URL, think budget, whether the secret exists, and a worker health check.

## Run Worker On This Mac

Terminal A:

```bash
pnpm champion:worker:local --think-ms=30000 --parallel-workers=auto
```

This starts `bot-worker/server.ts` on `http://localhost:8080`. It reads the existing Convex production `CHAMPION_BOT_WORKER_SECRET` and passes it to the local worker without printing it.
Use `--parallel-workers=1` to force the stable single-thread path. Use a number such as `--parallel-workers=12` or `--parallel-workers=16` to test a fixed worker-thread count. `auto` uses the machine's available CPU parallelism up to the worker's safety cap.

Parallel search splits both candidate actions and rollout samples, so high-core local machines can still help on turns with only a few legal bids or cards.

Terminal B, expose the local worker:

```bash
brew install cloudflare/cloudflare/cloudflared
cloudflared tunnel --url http://localhost:8080
```

Copy the generated `https://...trycloudflare.com` URL.

Terminal C, point Convex production at the tunnel:

```bash
pnpm champion:worker:use local https://YOUR-TUNNEL.trycloudflare.com --think-ms=30000
```

Now live production champion bot turns will run on this Mac for as long as the local worker and tunnel stay up.

## Restore Normal Fly Production

Run this as soon as local testing is done:

```bash
pnpm champion:worker:fly --think-ms=30000
```

Then verify:

```bash
pnpm champion:worker:status
fly status -a german-bridge-bot-worker
```

## Safety Notes

- Do not close the local worker or tunnel while production is pointed at the tunnel.
- Keep the Mac awake during testing.
- Do not paste or commit the worker secret.
- If anything feels off during a live game, immediately restore Fly with `pnpm champion:worker:fly --think-ms=30000`.
