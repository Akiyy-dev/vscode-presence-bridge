# VSCodePresence

VSCodePresence is a Visual Studio Code extension that collects editor state and exposes it over a local WebSocket server for external rich presence integrations.

## Current capabilities

- Starts a local WebSocket server on 127.0.0.1
- Broadcasts selected VS Code state fields to all connected clients
- Reacts to editor, workspace, Git, debug, theme, and configuration changes
- Lets users choose which fields are included in the outbound payload

## Supported status fields

- currentFileName
- currentFilePath
- languageId
- lineNumber
- columnNumber
- isDirty
- workspaceName
- workspaceFolders
- gitBranch
- isDebugging
- debugType
- openEditorsCount
- vscodeVersion
- themeName
- isZenMode
- editingTimeInMinutes

## WebSocket message format

Every outbound message uses the following structure:

```json
{
  "type": "status",
  "version": 1,
  "timestamp": "2026-04-15T12:34:56.000Z",
  "payload": {
    "currentFileName": "extension.ts",
    "languageId": "typescript"
  }
}
```

The server binds to ws://127.0.0.1:31337 by default.

## Development

Install dependencies:

```bash
npm install
```

Compile the extension:

```bash
npm run compile
```

Run the extension in a development host:

1. Open the workspace in VS Code.
2. Press F5.
3. Choose Run VSCodePresence.

## Testing

Run the automated extension tests:

```bash
npm test
```

Run a manual WebSocket check:

```bash
npx wscat -c ws://127.0.0.1:31337
```

Then trigger file, cursor, save, Git, or debug changes in the Extension Development Host and inspect the incoming JSON payloads.

## Settings

The extension contributes these settings:

- vscodpresence.enableWebSocket
- vscodpresence.websocketPort
- vscodpresence.selectedStatusItems

## Notes

- isZenMode currently returns null because the stable VS Code API does not expose Zen Mode state directly.
- The extension currently targets local integrations only and binds to 127.0.0.1.