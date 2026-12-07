# 🎁 Jingle Jackpot

A push-your-luck card game for a virtual holiday party: about 70 players in Teams breakout rooms, timed rounds, and player and house leaderboards revealed by the host after each round.

- **Players** open the link, enter a name, pick a house, and they're in. There is no login.
- **Each round:** someone in each breakout room clicks *Start a table* and reads out the 4-letter code. Everyone else joins with the code, and the leader clicks *Deal*.
- **The final round** seats the top N players at a ⭐ Champions Table automatically (where leaderboard points count for 3×). Everyone else plays at normal tables.

## Pages

| URL | Who |
| --- | --- |
| `/` | Players |
| `/admin` | Host (sign in with `ADMIN_KEY`): start, pause and end rounds, settings, houses, fix names, reset |
| `/display` | Big leaderboard to screen-share in the main Teams room |
| `/how-to-play` | Scripted hand for showing users a sample hand |

**Sound effects:** flips, busts, snowballs, the reveal drumroll and so on play short sounds made in the browser (no audio files). Your own moments are full volume, other players' are quieter. Sound is **off by default** everywhere: players turn it on and set the volume from 🔇/🔊 in the header (saved per browser), and the lobby suggests headphones so sounds don't leak into the Teams call. `/display` has its own toggle in the corner, also off by default: turn it on and tick *Include sound* when sharing in Teams to play the drumroll in the main room.

## Game rules (short version)

Each hand starts with everyone being dealt one card, one player at a time. A snowball or frostbite dealt this way is played right away, before the rest of the deal. Then, on your turn, **Flip** a card or **Bank** your points. If you flip a number you already have, you **bust** and score 0 for the hand. Your score is the sum of your numbers.

- **Fully loaded!** 7 different numbers give a **+15** bonus, and the hand ends at once.
- 🎁 **Gift:** +2, +4, +6, +8 or +10.
- 🥛 **Eggnog:** doubles the value of your non-Gift numbers.
- 🌿 **Mistletoe:** saves you from one bust (each one you hold saves one).
- 🥶 **Frostbite:** freeze any player still in the hand, including yourself (automatic if you're the last one in). Their cards lock in and they keep their points, but they're out for the rest of the hand.
- ❄️ **Snowball:** throw it at any player still in the hand (yourself included), who must flip 3 cards right away (stopping early if they bust). A snowball or frostbite they flip is played before the rest of their flips. If you're the only one left, it hits you.
- **Turn timer:** if it runs out (20 seconds by default), you bank automatically, or flip if you have no numbers yet.

The deck makeup is in `server/game/deck.ts` and the rules are in `server/game/engine.ts`.

## Scoring (set on the admin page)

- **Average per hand + placement bonus** (default): the average per hand, plus a bonus for your finishing place at your table (+10 for 1st, +5 for 2nd, +3 for 3rd).
- **Total points:** sum of all hand scores in the round.
- **Average per hand:** points ÷ max(hands played, minimum hands).
- **Table placement:** your finishing place at your table each round becomes points (10, 7, 5, …).

The event score is the sum of all rounds (with the ⭐ Champions Table counting for 3× leaderboard points in the final round).

**Revealing scores:** a round's scores stay off the public leaderboards while it runs and after it ends. When it ends, each player sees a round summary showing how their round points became leaderboard points under the current scoring mode. Once the last table finishes, the host clicks **🥁 Reveal round N scores**. Every screen shows a 3-second drumroll, then all leaderboards update together: scores count up, then rows re-sort. Starting the next round reveals an unrevealed round without the drumroll.

 The house score is the average event score of house members who have played. Changing the mode recalculates everything.

## Develop

```bash
npm install
npm run dev        # server on :3000 + Vite on :5173 (open http://localhost:5173)
npm test           # engine, leaderboard and game-flow unit tests
npm run typecheck
```

## Deploy (one container, one small disk)

All state lives in memory in a single process and is saved to `$DATA_DIR/state.json` every few seconds. **Run exactly one instance.**

Environment variables:

| Variable | Purpose |
| --- | --- |
| `ADMIN_KEY` | **Required in production** (at least 8 characters, not `changeme`). Secret for `/admin`. |
| `DATA_DIR` | Where `state.json` is saved. Default `./data`. |
| `PORT` | Default 3000. |
| `EVENT_TITLE` | Optional initial event title when starting with no `state.json`. Default `Jingle Jackpot` (also editable in `/admin`). |
| `DEFAULT_HOUSES` | Optional comma-separated initial house list when starting with no `state.json` (also editable in `/admin`). |
| `TRUST_PROXY` | Set to `1` if trusting `Fly-Client-IP` / `X-Forwarded-For` outside `NODE_ENV=production`. |

> Note: The Docker container runs as the non-root `node` user (UID 1000). Ensure any mounted `/data` volume is writable by UID 1000.

**Fly.io:** see the comments in `fly.toml`.

```bash
fly launch --no-deploy --copy-config
fly volumes create data --size 1
fly secrets set ADMIN_KEY=something-secret
fly deploy
```

**Render:** create a Blueprint from `render.yaml`, set `ADMIN_KEY`, and deploy.

**Anything else with Docker:**

```bash
docker build -t jingle-jackpot .
docker run -p 3000:3000 -e ADMIN_KEY=... -v jj-data:/data jingle-jackpot
```

## Test against a running server

```bash
# 70 bots at 10 tables playing for 60 seconds (adds bot players, so reset the event afterwards)
URL=https://your-app ADMIN_KEY=... BOTS=70 SECONDS=60 npm run loadtest
# Browser smoke test with 3 players (needs: npx playwright install chromium)
URL=https://your-app ADMIN_KEY=... OUT=/tmp npm run e2e
```

## Event-day runbook

**Before the party**

1. Deploy, open `/admin`, set the **houses**, round length, scoring mode and Champions Table size.
2. Do a dry run with a few coworkers, then click **Reset event** (type `RESET`).
3. Put the player link in the Teams chat.

**During the party**

1. While everyone is in the main room, have them open the link and join. The admin page shows the player count.
2. Open breakout rooms, then click **Start round N** on the admin page. The clock starts.
3. In each room, one person clicks **Start a table** and reads the code aloud. Everyone else joins, and the leader clicks **Deal**.
4. When the clock hits zero, hands in progress finish (or are discarded, depending on settings). Close the breakout rooms and screen-share `/display`.
5. Repeat for 2 or more rounds. Between rounds, ⭐ marks the current top N.
6. **Final round:** click **Start final round**. The top N land at the Champions Table automatically, so put them in their own breakout room. Everyone else forms tables as usual.

**If something goes wrong**

- **A player refreshes or loses connection:** they reconnect to the same seat automatically. While they're away, their turns are auto-banked after 2 seconds.
- **A player got a new laptop or cleared their browser:** they rejoin with a slightly different name. Use *remove* on the old entry if you need to.
- **A player is stuck at a dead table:** the table leader can *remove* players, and the host can *close* a table.
- **Round controls:** *Pause* freezes the round clock and turn timers. *End round now* sounds the buzzer early.
