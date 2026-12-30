# Claude MCP Manager

![Schalter der MCP-Verwaltung](docs/screenshot.png)

MCPs für Claude Code in einem Katalog sammeln und pro Projekt einschalten. Was aus ist, startet nicht und belegt keinen Kontext.

```
mcpm                    Oberfläche öffnen (http://127.0.0.1:4477)
mcpm on blender         im aktuellen Projekt einschalten
mcpm off blender        ausschalten
mcpm always lighthouse  in allen Projekten aktiv
mcpm list               Zustand im aktuellen Projekt
mcpm reset              Ursprungszustand wiederherstellen
mcpm updates            nach neuen Versionen suchen
mcpm help               alle Befehle
```

Änderungen gelten ab der nächsten Claude-Sitzung.

## Installation

Voraussetzungen: Claude Code, Node ab Version 20, Git. Getestet unter Linux.

```
git clone <Adresse des Repositorys>
cd claude-mcp-manager
ln -s "$PWD/bin/mcpm.mjs" ~/.local/bin/mcpm
mcpm migrate    # bisher globale MCPs in den Katalog legen und ausschalten
mcpm
```

`mcpm migrate` ist freiwillig. `mcpm reset` stellt den Stand davor wieder her.

## Zugangsdaten und Sicherheit

- API-Schlüssel und Tokens liegen nur in `~/.config/mcpm` und `~/.claude.json`, nie in diesem Ordner. Sicherungen enthalten sie ebenfalls.
- Die Oberfläche ist nur auf dem eigenen Rechner erreichbar (127.0.0.1) und lehnt Anfragen fremder Webseiten ab. Werte aus `env` und `headers` gibt sie verdeckt aus. Schlüssel in `args` oder `url` sind sichtbar.
- Ins Netz gehen Abfragen an die GitHub MCP Registry, npm und PyPI sowie das Laden von Logos von GitHub.
- Das Verzeichnis ist keine Sicherheitsprüfung. Eingeschaltete oder gemessene MCPs führen fremden Code aus.

## Einstellungen

`~/.config/mcpm/settings.json`, z. B. `{"projectsDir": "/home/ich/projekte"}` als Startordner der Ordnerauswahl.

## Funktionsweise

- Katalog: `~/.config/mcpm/catalog.json`. Claude Code kennt diese Datei nicht. Sie enthält Zugangsdaten, Dateirechte 600.
- Ein: Der Eintrag wird in `~/.claude.json` unter dem Projekt eingetragen ("local scope"). Bei Git-Projekten gilt er für das ganze Repository, sonst nur für genau diesen Ordner.
- Immer aktiv: Der Eintrag steht global ("user scope"). Einzelne Projekte können ihn über `disabledMcpServers` ausnehmen.
- Vor jeder Änderung an `~/.claude.json` entsteht eine Sicherung in `~/.config/mcpm/backups` (die letzten 40 und der Ursprungszustand). Zurückgesetzt werden nur MCP-Einträge, nicht Verlauf oder Einstellungen.
- Geschrieben wird mit derselben Sperre, die Claude Code verwendet (`~/.claude.json.lock`), und atomar.
- Das Verzeichnis kommt aus der GitHub MCP Registry und wird 24 Stunden zwischengespeichert. "Beliebt" ist eine feste Auswahl in `lib/registry.mjs`.

- Vorlagen: Der laufende Dienst beobachtet die Ordner und schaltet in neuen Unterordnern die gewählten MCPs ein, je Projekt einmal. Mit "Alle Unterverzeichnisse" bekommt jedes Unterverzeichnis den Eintrag. In Git-Repositories genügt die Wurzel. Ausgenommen sind technische Ordner wie node_modules oder venv. Ordner in einem Git-Repository gehen nicht, weil sich dort alle Unterordner dieselben MCPs teilen.
- Updates: geprüft werden MCPs mit fester Version (npx, uvx, docker). Umgestellt wird erst per Klick oder `mcpm update <name>`.

## Autostart

`mcpm autostart on` richtet unter Linux einen systemd-Benutzerdienst und den Startmenü-Eintrag "MCP-Verwaltung" ein, `mcpm autostart off` entfernt beides. Nach Änderungen am Code: `systemctl --user restart mcpm`.

Tests: `npm test`. Keine Abhängigkeiten außer Node ab Version 20 und Git.

## Geplant

- Skill "Aktiviere Blender hier", der `mcpm on` aufruft

## Lizenz

MIT, siehe [LICENSE](LICENSE). Mitgeliefert werden [Basecoat](https://basecoatui.com) (MIT), [Albert Sans](https://github.com/usted/Albert-Sans) (OFL 1.1) und [Lucide](https://lucide.dev) (ISC), Lizenztexte in `public/vendor/LICENSES.txt`.
