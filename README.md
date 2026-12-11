# Agent Hub

A Claude Code mod that adds four things to every session:

- **Prompt studio.** Tap **✦ Improve prompt** above the prompt box. In a terminal it rewrites your draft in place (with Undo). In the Claude app it opens a panel: type a rough prompt, press Improve, then Send it, Copy, Try again or Send mine instead. Turn on **Auto-improve** to have every prompt rewritten before Claude reads it (start a prompt with `!raw ` to skip once).
- **Model router.** Each prompt goes to the cheapest model that fits: quick questions to Haiku, everyday tasks to Sonnet, heavy work stays on your main model. Long conversations stay on the main model, where the prompt cache makes it cheaper.
- **Session messaging.** `/sessions` lists your other Claude Code sessions and `/tell <session> <message>` sends one a message. Incoming messages show as a toast and in the dashboard.
- **Agent Hub dashboard.** A live pane beside the chat with tabs for Overview (context gauge, cost, prompts, running agents), Agents (a card per agent), Activity (tool calls and messages) and Router (model split, tokens by model, recent decisions).

## Install

At the prompt of a terminal session:

```
/plugin install agent-hub --marketplace ezawuni/agent-hub
```

Answer `y` to add the marketplace, then pick the user scope so it loads in every session.

From a shell:

```bash
claude plugin install agent-hub --marketplace ezawuni/agent-hub
```

In the desktop app: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `ezawuni/agent-hub`, then **Add plugin**.

If this repository is private, your machine needs a git credential for github.com first (an SSH key, or `gh auth login` then `gh auth setup-git`).

Update later with `claude plugin update agent-hub`, then `/reload-plugins` in a running session.

## Commands

| Command | What it does |
| --- | --- |
| `/hub` | Open the Agent Hub dashboard |
| `/improve [text]` | Improve a prompt, or open the Prompt studio |
| `/auto-improve on\|off` | Rewrite every prompt before sending |
| `/route on\|off\|status` | Turn the model router on or off, or see its counts |
| `/route haiku\|sonnet\|main` | Force the model for your next prompt |
| `/sessions` | List your other sessions |
| `/tell <session> <message>` | Message another session |

## Notes

- The router and the prompt improver make small model calls (Haiku to classify, Sonnet to rewrite). They count toward your usage like any other request.
- `/sessions` uses the Claude Code cloud sessions connector when it is available. `/tell` works with a session id or name either way.
