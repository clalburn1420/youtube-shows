# YouTube shows

Shows a few YouTube channels as series, with seasons of 25 episodes, in Nuvio and Stremio. It lists video ids only. Videos play from YouTube.

- `shows.json`: the channels.
- `build.mjs`: reads each channel's video list and writes the addon to `dist`.
- `state`: every episode so far, oldest first. Only add to the end, so episode numbers never move.
