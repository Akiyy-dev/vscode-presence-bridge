import * as path from 'node:path';
import * as vscode from 'vscode';
import { WebSocket, WebSocketServer } from 'ws';

const DEFAULT_WEBSOCKET_PORT = 31337;
const EDIT_ACTIVITY_WINDOW_MS = 60_000;

type StatusKey = keyof VSCodeStatus;

const ALL_STATUS_ITEMS: StatusKey[] = [
  'currentFileName',
  'currentFilePath',
  'languageId',
  'lineNumber',
  'columnNumber',
  'isDirty',
  'workspaceName',
  'workspaceFolders',
  'gitBranch',
  'isDebugging',
  'debugType',
  'openEditorsCount',
  'vscodeVersion',
  'themeName',
  'isZenMode',
  'editingTimeInMinutes'
];

interface VSCodeStatus {
  currentFileName: string | null;
  currentFilePath: {
    relative: string | null;
    absolute: string | null;
  };
  languageId: string | null;
  lineNumber: number | null;
  columnNumber: number | null;
  isDirty: boolean;
  workspaceName: string | null;
  workspaceFolders: string[];
  gitBranch: string | null;
  isDebugging: boolean;
  debugType: string | null;
  openEditorsCount: number;
  vscodeVersion: string;
  themeName: string | null;
  isZenMode: boolean | null;
  editingTimeInMinutes: number;
}

interface GitExtension {
  readonly enabled: boolean;
  getAPI(version: 1): GitAPI;
}

interface GitAPI {
  readonly repositories: GitRepository[];
  readonly onDidOpenRepository: vscode.Event<GitRepository>;
  readonly onDidCloseRepository: vscode.Event<GitRepository>;
}

interface GitRepository {
  readonly rootUri: vscode.Uri;
  readonly state: GitRepositoryState;
}

interface GitRepositoryState {
  readonly HEAD: GitBranch | undefined;
  readonly onDidChange: vscode.Event<void>;
}

interface GitBranch {
  readonly name?: string;
}

let outputChannel: vscode.OutputChannel | undefined;
let webSocketServer: WebSocketServer | undefined;
let gitApi: GitAPI | undefined;
let editingElapsedMs = 0;
let lastEditTimestamp = 0;
const gitRepositoryListeners = new Map<string, vscode.Disposable>();

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  outputChannel = vscode.window.createOutputChannel('VSCodePresence');
  context.subscriptions.push(outputChannel);

  const configuration = vscode.workspace.getConfiguration('vscodpresence');
  const port = normalizePort(configuration.get<number>('websocketPort', DEFAULT_WEBSOCKET_PORT));
  const enableWebSocket = configuration.get<boolean>('enableWebSocket', true);

  if (enableWebSocket) {
    startWebSocketServer(port);
    context.subscriptions.push(new vscode.Disposable(() => stopWebSocketServer()));
  } else {
    logInfo('VSCodePresence: WebSocket Server is disabled by configuration.');
  }

  gitApi = await getGitApi();
  if (gitApi) {
    context.subscriptions.push(registerGitListeners(gitApi));
  }

  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(() => {
      void broadcastSelectedStatus();
    }),
    vscode.window.onDidChangeTextEditorSelection(() => {
      void broadcastSelectedStatus();
    }),
    vscode.window.onDidChangeActiveColorTheme(() => {
      void broadcastSelectedStatus();
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      trackEditingActivity(event);
      void broadcastSelectedStatus();
    }),
    vscode.workspace.onDidSaveTextDocument(() => {
      void broadcastSelectedStatus();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      void broadcastSelectedStatus();
    }),
    vscode.debug.onDidStartDebugSession(() => {
      void broadcastSelectedStatus();
    }),
    vscode.debug.onDidTerminateDebugSession(() => {
      void broadcastSelectedStatus();
    }),
    vscode.window.tabGroups.onDidChangeTabs(() => {
      void broadcastSelectedStatus();
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      const affectsSelection = event.affectsConfiguration('vscodpresence.selectedStatusItems');
      const affectsServer =
        event.affectsConfiguration('vscodpresence.enableWebSocket') ||
        event.affectsConfiguration('vscodpresence.websocketPort');

      if (affectsServer) {
        restartWebSocketServerFromConfiguration();
      }

      if (affectsSelection || affectsServer) {
        void broadcastSelectedStatus();
      }
    })
  );

  // Future collectors can be hooked here if richer state aggregation is added later.
  void broadcastSelectedStatus();
}

export function deactivate(): void {
  stopWebSocketServer();
  disposeGitRepositoryListeners();
}

export function getAllVSCodeStatus(): VSCodeStatus {
  const editor = vscode.window.activeTextEditor;
  const document = editor?.document;
  const selection = editor?.selection.active;

  return {
    currentFileName: document ? path.basename(document.fileName) : null,
    currentFilePath: {
      relative: document ? vscode.workspace.asRelativePath(document.uri, false) : null,
      absolute: document ? getAbsoluteDocumentPath(document.uri) : null
    },
    languageId: document?.languageId ?? null,
    lineNumber: selection ? selection.line + 1 : null,
    columnNumber: selection ? selection.character + 1 : null,
    isDirty: document?.isDirty ?? false,
    workspaceName: getWorkspaceName(),
    workspaceFolders: (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath),
    gitBranch: getGitBranchForUri(document?.uri),
    isDebugging: vscode.debug.activeDebugSession !== undefined,
    debugType: vscode.debug.activeDebugSession?.type ?? null,
    openEditorsCount: getOpenEditorsCount(),
    vscodeVersion: vscode.version,
    themeName: vscode.workspace.getConfiguration('workbench').get<string>('colorTheme') ?? null,
    isZenMode: getZenModeState(),
    editingTimeInMinutes: getEditingTimeInMinutes()
  };
}

function startWebSocketServer(port: number): void {
  stopWebSocketServer();

  try {
    webSocketServer = new WebSocketServer({ host: '127.0.0.1', port });

    webSocketServer.on('listening', () => {
      const message = `VSCodePresence: WebSocket Server running on ws://127.0.0.1:${port}`;
      console.log(message);
      logInfo(message);
      void broadcastSelectedStatus();
    });

    webSocketServer.on('connection', (socket: WebSocket) => {
      const initialPayload = filterStatusPayload(getAllVSCodeStatus(), getSelectedStatusItems());
      socket.send(JSON.stringify(initialPayload));
    });

    webSocketServer.on('error', (error: Error) => {
      logInfo(`VSCodePresence: WebSocket Server error: ${error.message}`);
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logInfo(`VSCodePresence: Failed to start WebSocket Server: ${message}`);
  }
}

function stopWebSocketServer(): void {
  if (!webSocketServer) {
    return;
  }

  for (const client of webSocketServer.clients) {
    client.close();
  }

  webSocketServer.close();
  webSocketServer = undefined;
}

function restartWebSocketServerFromConfiguration(): void {
  const configuration = vscode.workspace.getConfiguration('vscodpresence');
  const enableWebSocket = configuration.get<boolean>('enableWebSocket', true);
  const port = normalizePort(configuration.get<number>('websocketPort', DEFAULT_WEBSOCKET_PORT));

  if (!enableWebSocket) {
    stopWebSocketServer();
    logInfo('VSCodePresence: WebSocket Server is disabled by configuration.');
    return;
  }

  startWebSocketServer(port);
}

async function broadcastSelectedStatus(): Promise<void> {
  if (!webSocketServer) {
    return;
  }

  const payload = filterStatusPayload(getAllVSCodeStatus(), getSelectedStatusItems());
  const message = JSON.stringify(payload);

  for (const client of webSocketServer.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  }
}

function filterStatusPayload(status: VSCodeStatus, selectedItems: StatusKey[]): Partial<VSCodeStatus> {
  const payload: Partial<Record<StatusKey, VSCodeStatus[StatusKey]>> = {};

  for (const key of selectedItems) {
    payload[key] = status[key];
  }

  return payload as Partial<VSCodeStatus>;
}

function getSelectedStatusItems(): StatusKey[] {
  const configuredItems = vscode.workspace
    .getConfiguration('vscodpresence')
    .get<string[]>('selectedStatusItems', ALL_STATUS_ITEMS);

  const validItems = configuredItems.filter(isStatusKey);
  return validItems.length > 0 ? validItems : ALL_STATUS_ITEMS;
}

function isStatusKey(value: string): value is StatusKey {
  return ALL_STATUS_ITEMS.includes(value as StatusKey);
}

function trackEditingActivity(event: vscode.TextDocumentChangeEvent): void {
  if (event.contentChanges.length === 0) {
    return;
  }

  const now = Date.now();
  if (lastEditTimestamp > 0 && now - lastEditTimestamp <= EDIT_ACTIVITY_WINDOW_MS) {
    editingElapsedMs += now - lastEditTimestamp;
  }

  lastEditTimestamp = now;
}

function getEditingTimeInMinutes(): number {
  let total = editingElapsedMs;

  if (lastEditTimestamp > 0) {
    const idleDuration = Date.now() - lastEditTimestamp;
    if (idleDuration <= EDIT_ACTIVITY_WINDOW_MS) {
      total += idleDuration;
    }
  }

  return Number((total / 60_000).toFixed(2));
}

function getAbsoluteDocumentPath(uri: vscode.Uri): string {
  return uri.scheme === 'file' ? uri.fsPath : uri.toString();
}

function getWorkspaceName(): string | null {
  const folders = vscode.workspace.workspaceFolders;

  if (folders && folders.length === 1) {
    return folders[0].name;
  }

  if (vscode.workspace.workspaceFile) {
    return path.basename(vscode.workspace.workspaceFile.fsPath, path.extname(vscode.workspace.workspaceFile.fsPath));
  }

  return null;
}

function getOpenEditorsCount(): number {
  return vscode.window.tabGroups.all.reduce((count, group) => count + group.tabs.length, 0);
}

function getZenModeState(): boolean | null {
  // Zen Mode active state is not exposed through the stable VS Code API today.
  return null;
}

function getGitBranchForUri(uri: vscode.Uri | undefined): string | null {
  if (!gitApi || gitApi.repositories.length === 0) {
    return null;
  }

  const repository = findRepositoryForUri(uri) ?? gitApi.repositories[0];
  return repository.state.HEAD?.name ?? null;
}

function findRepositoryForUri(uri: vscode.Uri | undefined): GitRepository | undefined {
  if (!uri) {
    return undefined;
  }

  const normalizedPath = uri.fsPath.toLowerCase();
  return gitApi?.repositories.find((repository) => normalizedPath.startsWith(repository.rootUri.fsPath.toLowerCase()));
}

async function getGitApi(): Promise<GitAPI | undefined> {
  const extension = vscode.extensions.getExtension<GitExtension>('vscode.git');
  if (!extension) {
    return undefined;
  }

  const gitExtension = extension.isActive ? extension.exports : await extension.activate();
  return gitExtension?.enabled ? gitExtension.getAPI(1) : undefined;
}

function registerGitListeners(api: GitAPI): vscode.Disposable {
  refreshGitRepositoryListeners(api);

  const openRepositoryDisposable = api.onDidOpenRepository(() => {
    refreshGitRepositoryListeners(api);
    void broadcastSelectedStatus();
  });

  const closeRepositoryDisposable = api.onDidCloseRepository(() => {
    refreshGitRepositoryListeners(api);
    void broadcastSelectedStatus();
  });

  return vscode.Disposable.from(
    openRepositoryDisposable,
    closeRepositoryDisposable,
    new vscode.Disposable(() => disposeGitRepositoryListeners())
  );
}

function refreshGitRepositoryListeners(api: GitAPI): void {
  const activeRepositoryKeys = new Set(api.repositories.map((repository) => repository.rootUri.toString()));

  for (const repository of api.repositories) {
    const key = repository.rootUri.toString();
    if (gitRepositoryListeners.has(key)) {
      continue;
    }

    const disposable = repository.state.onDidChange(() => {
      void broadcastSelectedStatus();
    });

    gitRepositoryListeners.set(key, disposable);
  }

  for (const [key, disposable] of gitRepositoryListeners.entries()) {
    if (activeRepositoryKeys.has(key)) {
      continue;
    }

    disposable.dispose();
    gitRepositoryListeners.delete(key);
  }
}

function disposeGitRepositoryListeners(): void {
  for (const disposable of gitRepositoryListeners.values()) {
    disposable.dispose();
  }

  gitRepositoryListeners.clear();
}

function normalizePort(port: number): number {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return DEFAULT_WEBSOCKET_PORT;
  }

  return port;
}

function logInfo(message: string): void {
  outputChannel?.appendLine(message);
}