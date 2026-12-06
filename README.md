# 🎄 Naughty List

A drop-in holiday party game. Each guest has one target and one secret word at a time.
Get your target to say the word, and they tap **You got me** on their phone. If you think
you know who's hunting you, tap **Naughty!** and name them.

One Node server runs everything. The pieces:

| URL     | Who            | What                                                                 |
|---------|----------------|----------------------------------------------------------------------|
| `/`     | Guests' phones | Join with a name, see your target and secret word, **You got me**, **Naughty!** |
| `/tv`   | The TV         | Top five, a big QR code to join, and a live feed of what's happening |
| `/host` | You            | Switch between total points and points per hour, remove guests, start a new game |
| `/scores` | The TV       | A separate, hand-kept leaderboard showing everyone's score (no Naughty List involved) |
| `/scores/admin` | You    | Add a name and score (same name replaces the score), +/− buttons, remove, set the TV title, clear |

All state updates live over WebSockets (Socket.IO), so phones and the TV change within milliseconds.

## Run it locally

```bash
npm install
npm start            # prints the guest, TV and host URLs plus the host key
```

The QR code automatically uses your laptop's Wi-Fi IP, so phones on the same Wi-Fi can scan it.
Set `HOST_KEY=something` to choose the host key yourself.

| Env var      | Default         | Purpose                                                  |
|--------------|-----------------|----------------------------------------------------------|
| `PORT`       | `3000`          | HTTP port                                                |
| `PUBLIC_URL` | (auto)          | URL in the QR code, e.g. `https://naughty.up.railway.app` |
| `HOST_KEY`   | random, saved   | Unlocks `/host`                                          |
| `DATA_DIR`   | `./data`        | Where `state.json` (game) and `scores.json` (`/scores` board) are saved |

## Rules as implemented

- **Join:** you're spliced into a single loop of hunters. A guest who is alone waits until someone else joins.
- **You got me:** the person who says the word taps it. Their hunter gets +1 and takes over their target
  with a **fresh word**. That way the victim can't sabotage the next round, because they never knew it.
  The victim isn't out: they get a new spot in the loop and a new word.
- **Naughty!:** if you name your actual hunter, you take a point from them (+1 you, −1 them) and they get a new word
  for you. If you're wrong, you lose a point. There's a 15-second cooldown so nobody can rapid-fire guesses.
- **Leaving:** the "heading home" button (or host Remove) stitches your hunter to your target. Your points stay on the board.
  If you come back on the same phone, you can rejoin.
- **Points per hour:** points divided by time actually in the game, with a minimum of 30 minutes,
  so someone who scores once right after arriving doesn't jump to the top.
- Phones remember who you are (localStorage), so refreshing or a dead battery won't lose your spot.

## Testing

```bash
npm test                                   # rules engine + real-socket end-to-end tests
npm start &                                # then, in another terminal:
npm run simulate -- --guests 150 --minutes 2 --every 1500
```

The simulator connects that many bot guests over real WebSockets. They arrive in waves, tap
**You got me**, make accusations, leave and rejoin. Open `/tv` while it runs to watch the board.
At the end it prints latency and checks that every guest's target is still a real player and that
the loop is unbroken. Point `--url` at a deployed server to test it before the party (then hit
**Start a brand-new game** in `/host` to clear the bots).

To check a real phone, run locally and scan the QR code. To get a public HTTPS link straight to your laptop without
deploying: `npx cloudflared tunnel --url http://localhost:3000` and set `PUBLIC_URL` to the link it prints.

## Deploying

The game keeps state in memory and saves it to one file, so **run exactly one instance**. Any host
that runs a long-lived Node process with WebSockets works. Serverless platforms like Vercel or Netlify functions
don't fit, because they can't hold socket connections open.

**Recommended: Railway (Hobby plan)**
1. Push this folder to a GitHub repo, then in Railway choose New Project → Deploy from GitHub.
2. Add a Volume mounted at `/data`, and set variables `DATA_DIR=/data` and `HOST_KEY=<your choice>`.
3. Under Networking, Generate Domain, then set `PUBLIC_URL` to that domain.
4. Each push to `main` redeploys automatically.

**Other options**
- **Fly.io:** `fly launch` (uses the Dockerfile), `fly volumes create data`, mount it at `/data`, keep it to 1 machine with
  `min_machines_running = 1`.
- **Render:** web service from the repo. Avoid the free tier on party night, because it sleeps after idle time and the first scan can take
  close to a minute to wake it. Use a paid instance plus a disk at `/data`.
- **Your laptop on the home Wi-Fi:** free and no setup, but every guest has to be on your Wi-Fi and the laptop must stay awake.
