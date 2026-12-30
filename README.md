# MCP Fuse Box

Turn MCP servers on and off per project, for Claude Code.

[![Version](https://img.shields.io/github/package-json/v/weschkalnies/mcp-fusebox?label=version&color=14532d)](CHANGELOG.md)
[![Tests](https://github.com/weschkalnies/mcp-fusebox/actions/workflows/test.yml/badge.svg)](https://github.com/weschkalnies/mcp-fusebox/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-14532d)](LICENSE)
[![Buy me a coffee](https://img.shields.io/badge/Buy%20me%20a%20coffee-ffdd00?logo=buymeacoffee&logoColor=000)](https://buymeacoffee.com/weschkalnies)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
  <img src="docs/screenshot.png" alt="List of MCP servers in groups, each with one switch for the current project and one for all projects">
</picture>

An MCP server you add globally starts in every Claude Code session and takes up context, even where you never use it. MCP Fuse Box keeps all your servers in one catalog instead. They stay off until you switch them on for a project.

## Features

- **Switches per project.** Or "always on" for the few you need everywhere. Groups switch several at once.
- **Directory with install button.** Search the GitHub MCP Registry, filter by category, and fill in API keys in a form.
- **Templates.** New projects in a folder start with the MCPs you chose, for example Playwright for everything under `~/projects/web`.
- **Measuring.** Starts a server once and estimates how many tokens it costs at session start.
- **Update check.** Finds newer versions of servers with a fixed version. Nothing changes until you click.
- **Backups.** One before every change, plus the original state from before you used the tool.
- **Browser and terminal.** Switches, templates, updates and backups also work from the command line.
- English and German, light and dark mode. No dependencies, no account, no telemetry.

![Directory of MCP servers with search field, categories and install buttons](docs/directory.png)

## Installation

You need [Claude Code](https://code.claude.com/docs), [Node.js](https://nodejs.org) 22 or newer and Git.

```
git clone https://github.com/weschkalnies/mcp-fusebox.git
cd mcp-fusebox
npm link
fusebox
```

`npm link` makes the `fusebox` command available. If it may not write to the global folder on Linux or macOS, use this instead:

```
ln -s "$PWD/bin/fusebox.mjs" ~/.local/bin/fusebox
```

The interface opens at http://127.0.0.1:4477. To start it at every login, run `fusebox autostart on`.

### First steps

1. Run `fusebox migrate` to move your global MCP servers into the catalog and turn them off. This is optional.
2. Choose a project and switch on what it needs.
3. Start a new Claude Code session in that project. `claude --continue` resumes the last conversation.

To undo everything, run `fusebox reset`. It restores the MCP entries as they were before you used the tool.

### Update

```
cd mcp-fusebox
git pull
```

Then restart `fusebox`. With autostart on Linux: `systemctl --user restart fusebox`.

## Command line

```
fusebox                       open the interface
fusebox list                  servers and their state in the current project
fusebox on playwright         turn on in the current project
fusebox off playwright        turn off
fusebox always context7       on in all projects
fusebox test playwright       count tools, estimate context
fusebox updates               look for new versions
fusebox reset                 restore the original state
fusebox help                  all commands
```

## Platforms

| | Linux | macOS | Windows |
|---|---|---|---|
| Status | supported | **experimental** | **experimental** |
| Folder dialog | kdialog or zenity | built in | built in |
| Autostart | systemd | launchd | Run entry in the registry |

- macOS has not been tried on a real Mac yet.
- Windows has only been tried partly, under Wine. The folder dialog and autostart are untested there. `fusebox autostart off` does not stop an interface that is already running.
- In WSL, install MCP Fuse Box inside WSL, next to Claude Code.

If you try it on macOS or Windows, please [open an issue](https://github.com/weschkalnies/mcp-fusebox/issues) and say what worked and what did not.

## Credentials and security

- API keys and tokens are stored only in `~/.claude.json` and `~/.config/mcp-fusebox` on your computer. The backups there contain them too.
- The interface can only be reached from your own computer and refuses requests from other websites. Values in `env` and `headers` are hidden. Keys in `args` or `url` are visible.
- It connects to GitHub (directory, logos), npm and PyPI (updates), and to the MCP servers you measure.
- The directory is not a security review. Servers you turn on or measure run third-party code on your computer.

## How it works

Claude Code reads MCP servers from `~/.claude.json`. MCP Fuse Box writes there and keeps everything that is off in its own file, `~/.config/mcp-fusebox/catalog.json`.

- **On in a project** is an entry in "local scope". In a Git project it covers the whole repository, otherwise only that folder.
- **Always on** is an entry in "user scope". Single projects can opt out.
- **Writing** uses the same lock as Claude Code and replaces the file in one step. The last 40 backups are kept. Restoring touches MCP entries only.
- **Templates** work while the interface is running. Each new project is set up once, so what you turn off later stays off. "Include all subfolders" covers up to 1000 folders and skips technical ones such as `node_modules`.
- **Categories** are derived from title, description and GitHub topics, because the registry has none. Some servers have no category or a wrong one. Servers marked "Addition" are not in the registry and were added by hand.

## Development

There is no build step.

```
npm test
```

GitHub runs the tests on Linux, macOS and Windows after every push. Texts are written in English in the code, the German ones are in `public/i18n.js`.

To release a new version, add a `## x.y.z` section to [CHANGELOG.md](CHANGELOG.md), commit it, and run `npm version patch` (or `minor`, `major`). That raises the number in `package.json`, commits it and creates a Git tag. The interface and `fusebox --version` read the number from there.

## Support

If MCP Fuse Box is useful to you: [buy me a coffee](https://buymeacoffee.com/weschkalnies) ☕

## License

[MIT](LICENSE). Bundled: [Basecoat](https://basecoatui.com) (MIT), [Albert Sans](https://github.com/usted/Albert-Sans) (OFL 1.1) and [Lucide](https://lucide.dev) (ISC). Their license texts are in `public/vendor/LICENSES.txt`.

This is an independent project. It is not affiliated with or endorsed by Anthropic. Claude is a trademark of Anthropic.
