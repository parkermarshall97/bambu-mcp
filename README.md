# Bambu MCP

Lets an AI assistant start, pause, resume and cancel prints on a Bambu Lab printer, and only after you say yes to each one. It is the printer-control companion to the `bambu-studio-ai` skill, which finds, designs, checks and previews models.

Forked from [griches/bambu-mcp](https://github.com/griches/bambu-mcp) and deliberately much smaller. See [CHANGELOG.md](CHANGELOG.md) for what was removed and why.

## How a print starts

1. You review and slice the model in Bambu Studio, then export the sliced plate (`.gcode.3mf`).
2. The assistant uploads the file. Nothing prints yet.
3. The assistant asks to start it. The server checks the file against the printer and describes the print: plate, filament, AMS slot, build plate and time.
4. You say yes. The assistant passes back a one-time code and the print starts.
5. The server reports success only when the printer itself says it has started.

Pausing, resuming and canceling work the same way. For an emergency, use the printer's screen: it is always faster.

The code makes sure every action is described first. It can't prove that a person said yes, so **don't set your assistant to always allow** `start_print`, `pause_print`, `resume_print` or `cancel_print`.

## It refuses to print when

- the file isn't sliced, or was sliced for another printer model or nozzle size
- the file has several plates and you haven't said which one
- the filament's material and color don't match exactly one loaded AMS slot, and you haven't chosen a slot
- the printer is busy, or the file or loaded filament changed after you said yes

Printing from the external spool isn't supported. Use Bambu Studio for that.

## Tools

| Tool | What it does | Needs your yes |
|---|---|---|
| `list_printers` | Saved printers and whether they are connected | No |
| `reconnect_printer` | Connect again after the printer was off | No |
| `get_status` | Progress, temperatures and loaded filament | No |
| `list_files` | `.3mf` files on the printer | No |
| `upload_file` | Copy a sliced file to the printer | No |
| `start_print` | Start a print | Every time |
| `pause_print`, `resume_print`, `cancel_print` | Control the current print | Every time |

## Printer settings

Sending commands needs **LAN Only Mode** and **Developer Mode**, both on the printer's touchscreen. While they are on, the printer is disconnected from Bambu's cloud, so Bambu Handy and cloud printing don't work, and anyone on your network with the access code can control the printer. Turn them off to get the cloud features back.

## Install

Needs Node.js 22 or newer. Don't use `npx @griches/bambu-mcp`: that package name isn't published by this project.

```
npm ci --ignore-scripts
npm run build
claude mcp add bambu -- node /full/path/to/bambu-mcp/dist/index.js
```

Save your printer from a terminal, so the access code never goes through a chat:

```
node dist/index.js setup --id a1 --name "My A1" --host 192.168.1.50 --serial SERIAL --model A1
```

It then asks for the access code without showing it. Printers saved by an older version keep working.

## Security

- The access code is stored in `~/.bambu-mcp/printers.json`. On Windows it is encrypted for your Windows account. On macOS and Linux the file is readable only by you.
- The server talks only to the printer, on your local network (ports 8883 and 990).
- The connection is encrypted, but the printer's identity isn't verified, because its certificate can't be checked against a local address. Use it only on a network you trust.
- No Bambu Lab keys or certificates are included.

## Development

`npm test` builds the server and runs the tests. They use a simulated printer and never contact a real one.
