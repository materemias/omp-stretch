# omp-stretch

**Your agent writes a wall of text, you don't need to read it all.**

![omp in Tern: a reply in gists, two stretches opened in place, one closed with «, ✦ asking the model for more in place, then /stretch light](docs/stretch.gif)

Replies arrive short: one clause per paragraph or list item. Pick a linked phrase and its detail grows right where it stands; pick `«` and it shrinks back. At the bottom of a stretch, pick ✦ and the model writes more right there. The model is told which parts you opened, so it doesn't assume you read the rest. In Tern you click, or tap in Tern on your phone. In a plain terminal you press omp's link hint key (`Alt+O` by default) and type the letter tagged on the phrase, or click it with omp's mouse mode on; press the key twice to pick stretches that have scrolled off screen.

<details>
<summary>In a plain terminal</summary>

![omp in kitty: Alt+O tags the stretches, typing a tag opens one in place, « closes it, ✦ asks the model for more, then Alt+O twice opens a stretch above the screen](docs/stretch-plain.gif)

</details>

Shamelessly copying [cc-stretch](https://github.com/pro-vi/cc-stretch), the stretchtext plugin for Claude Code, brought to [omp](https://github.com/can1357/oh-my-pi), in Tern and in plain terminals.

## Install

```sh
omp plugin marketplace add materemias/omp-stretch
omp plugin install omp-stretch@omp-stretch
```

It needs omp 19.2.0 or newer. Then set it up for where you run omp:

- **Plain terminal** (kitty, Ghostty, WezTerm, tmux, …): turn on **Tools → Extensions → Extension Reply Renderers** in omp's settings, or add this to `~/.omp/agent/config.yml`:

  ```yaml
  extensionRenderers:
    assistantText: true
  ```

  Then pick how you open stretches. omp's link hint key (`app.links.hint`, `Alt+O` by default) works out of the box. To click them instead, also turn on **Appearance → Display → Mouse Click-to-Focus**, or add `mouse: true` under `tui:` in `config.yml`. While mouse mode is on, omp takes over the mouse: select text with `Shift`+drag and scroll with `Shift`+wheel.
- **Tern**, on the desktop and on the phone: turn on **Extension Reply Renderers** as for a plain terminal, since Tern draws the stretches through it. With Tern 1.0.1 and omp 19.8.7 or newer there is nothing else to install, also when omp runs on another machine. Older versions, and omp inside tmux, need [the Tern plugin](#the-tern-plugin-for-older-versions-and-tmux).

Restart omp, then run `/stretch status`. Its `Clicks:` line should say `on`; if it says `off`, it lists what is missing. Until then, the model isn't asked to write stretches, and replies that already hold some show them fully open, or as raw `{{short|long}}` markup while **Extension Reply Renderers** is off.

If you use omp's advisor, add this line to `~/.omp/agent/WATCHDOG.md` so it knows the `{{short|long}}` markup is the reply format and doesn't ask the agent to remove it:

```
@~/.omp/plugins/node_modules/omp-stretch/advisor.md
```

### The Tern plugin, for older versions and tmux

You need it only when Tern doesn't pass link clicks to omp:

- Tern is older than 1.0.1, or omp is older than 19.8.7.
- omp draws plain rows in a Tern pane, as it does inside tmux.
- An older Tern window is attached to the session, such as a phone you haven't updated. While it is, clicks need the plugin in your up-to-date windows too.

Link it on the machine that runs omp:

```sh
tern plugin link ~/.omp/plugins/node_modules/omp-stretch/tern-plugin
```

If you click in a Tern window on another machine, install it there too. That machine needs no omp:

```sh
tern plugin install github.com/materemias/omp-stretch/tern-plugin
```

On iOS you would have to copy the plugin in by hand through the Files app, so update Tern there instead.

If you have the plugin from before and none of this applies, remove it with `tern plugin unlink omp-stretch`, or `tern plugin remove omp-stretch` where you installed it. `/stretch status` says `the Tern plugin is not needed` when Tern passes the clicks itself.

### If `/stretch` disappears

If `omp plugin list` still shows `omp-stretch@omp-stretch` but omp no longer recognizes `/stretch`, check `~/.omp/plugins/node_modules/omp-stretch`. Running `npm prune` in `~/.omp/plugins` can remove the link to the marketplace install.

On omp 19.7.0 or later, run `omp plugin doctor` in a shell to check for a missing link. Review the reported issues, then run `omp plugin doctor --fix` to restore the link from the local cache. Restart omp and run `/stretch status`.

If the link points to a missing target or a directory occupies its path, doctor leaves it alone. Check the path before replacing anything.

## Updates

Once a day at most, omp-stretch asks GitHub for its latest release. A newer one shows a single notice in omp, once per version; after that, `/stretch status` keeps naming it. Run `/stretch update` to install it, then restart omp. It refreshes the marketplace and upgrades the plugin. By hand, that is `omp plugin marketplace update omp-stretch` and `omp plugin upgrade omp-stretch@omp-stretch`.

If you linked the Tern plugin, `/stretch update` also points the link at the new copy, which Tern would otherwise keep on the old one. By hand, run the `tern plugin link` line above again.

On a machine where you installed only the Tern plugin, the plugin checks the same way and shows a toast once per version. Run **Update omp stretch** from Tern's palette to install it, or by hand:

```sh
tern plugin install github.com/materemias/omp-stretch/tern-plugin --force
```

With the Tern plugin on both machines, opening a stretch in a remote host's pane shows a toast if the two are different releases. It says which side is older and how to update it, once per pair of releases. The host's plugin must be 0.9.2 or newer to check.

Set `OMP_STRETCH_UPDATE_CHECK=0` in omp's environment to turn the omp check off. Only a copy omp installed checks; a checkout you linked yourself does not.

## Modes

`/stretch` alone opens a menu: what's in effect on top, the modes below with the current one marked, the motion, and the update. `/stretch <mode>` sets the mode directly. The choice applies to every omp session; `/stretch status` shows what's in effect.

| Mode | In view |
| --- | --- |
| `dense` (default) | Each paragraph's gist only; the model uses stretches heavily. |
| `light` | A sentence or two per paragraph; the model uses stretches sparingly. |
| `section` (experimental) | One line per section under a heading; opening one shows that section in dense form. |
| `off` | Plain replies, no stretches. |

In Tern, an opened stretch grows into place. `/stretch motion grow` (default) takes up to 0.7 seconds, `fast` 0.2 seconds, and `instant` shows it whole at once. A plain terminal always opens stretches at once.

## Benefits

You read about 40% fewer words before opening anything: 157 words per reply against 263 before, across my recent sessions. The detail is one pick away, and details can hold further details. The cost is about 0.3% of a session's cost: the model writes every level up front, so you read less, but you don't pay less.

Deep in a long session the model tends to stop writing stretches, and one plain reply tends to be followed by more. So when a reply comes back with 800 or more characters of prose (code blocks aside) and no stretches, your next message carries a one-line reminder, about 30 tokens. A conversation that may have started without the instructions, such as one a voice call opened, gets them in full once instead, about 900 tokens.

## Ask for more

When a stretch and every stretch inside it are open, it ends in `✦ «`. Pick ✦ and the model writes what comes next in that section, right there, as another stretch you can open further or deepen again. It runs as a side question over the whole conversation, like `/btw`, so the transcript stays as it was; the model hears what it added with your next message. Answers are saved with the session.

A press is a model call. It reuses the conversation's prompt cache and is capped at 1,500 output tokens where the model allows a cap; on Codex, Cursor and budget-thinking models with thinking on, it runs uncapped.

## Works well with

Each of these runs fine on its own, and none needs setup for the others.

- **[tern-awui](https://github.com/materemias/tern-awui)**, the phone and browser companion for omp in Tern, shows the same stretches as links. Open one on the phone and it opens in the Tern pane too, and the reverse; ✦ works from the phone as well, with the pane's model. The model's read note counts what you opened on either side. tern-awui draws them with this repo's parser, imported as `omp-stretch/stretch-core`, so both sides name each stretch alike.
- **[omp-compact](https://github.com/arksdev/omp-compact)** folds omp's tool log to one line per action. With the reply opening at its gist too, a long run reads in a few lines.
- **[Sterna](https://github.com/materemias/sterna)** (formerly CodexBar AgentView), a Tern dashboard of your agent sessions, shows a reply's gist in its session previews instead of the raw `{{short|long}}` markup.
- **[tern-focus-widen](https://github.com/materemias/tern-focus-widen)** widens the focused column in a Tern tab of four or more, so the agent you read gets the room while short gists fit the narrow columns beside it.

## Limits

- With **Extension Reply Renderers** off, replies that already hold stretches show the raw `{{short|long}}` markup. Your sessions always keep the full text.
- In a plain terminal, a stretch opens at once instead of growing word by word, and a ✦ answer appears when it's finished while the footer counts the seconds: redrawing a reply in scrollback rebuilds the whole scrollback, so neither can animate there.
- Which stretches are open is forgotten when omp restarts.
- `/btw` answers come plain, since that panel can't open stretches.
- A literal placeholder without a pipe, such as `{{name}}`, stays unchanged. Put template expressions containing pipes in code spans so they are not mistaken for stretches.
- A whole sentence written without a pipe, such as `Done. {{It took a minute.}}`, is a long form the model wrote without its short form: it opens from the words before it.
- omp's "Copy answer" copies the reply as drawn: closed stretches stay short, and their links only work in this omp.

MIT. The parser, the growth logic and the guide are ported from cc-stretch (MIT).
