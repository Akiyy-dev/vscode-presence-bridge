"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.activate = activate;
exports.deactivate = deactivate;
exports.getAllVSCodeStatus = getAllVSCodeStatus;
const path = __importStar(require("node:path"));
const vscode = __importStar(require("vscode"));
const ws_1 = require("ws");
const DEFAULT_WEBSOCKET_PORT = 31337;
const EDIT_ACTIVITY_WINDOW_MS = 60_000;
const ALL_STATUS_ITEMS = [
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
let outputChannel;
let webSocketServer;
let gitApi;
let editingElapsedMs = 0;
let lastEditTimestamp = 0;
const gitRepositoryListeners = new Map();
async function activate(context) {
    outputChannel = vscode.window.createOutputChannel('VSCodePresence');
    context.subscriptions.push(outputChannel);
    const configuration = vscode.workspace.getConfiguration('vscodpresence');
    const port = normalizePort(configuration.get('websocketPort', DEFAULT_WEBSOCKET_PORT));
    const enableWebSocket = configuration.get('enableWebSocket', true);
    if (enableWebSocket) {
        startWebSocketServer(port);
        context.subscriptions.push(new vscode.Disposable(() => stopWebSocketServer()));
    }
    else {
        logInfo('VSCodePresence: WebSocket Server is disabled by configuration.');
    }
    gitApi = await getGitApi();
    if (gitApi) {
        context.subscriptions.push(registerGitListeners(gitApi));
    }
    context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(() => {
        void broadcastSelectedStatus();
    }), vscode.window.onDidChangeTextEditorSelection(() => {
        void broadcastSelectedStatus();
    }), vscode.window.onDidChangeActiveColorTheme(() => {
        void broadcastSelectedStatus();
    }), vscode.workspace.onDidChangeTextDocument((event) => {
        trackEditingActivity(event);
        void broadcastSelectedStatus();
    }), vscode.workspace.onDidSaveTextDocument(() => {
        void broadcastSelectedStatus();
    }), vscode.workspace.onDidChangeWorkspaceFolders(() => {
        void broadcastSelectedStatus();
    }), vscode.debug.onDidStartDebugSession(() => {
        void broadcastSelectedStatus();
    }), vscode.debug.onDidTerminateDebugSession(() => {
        void broadcastSelectedStatus();
    }), vscode.window.tabGroups.onDidChangeTabs(() => {
        void broadcastSelectedStatus();
    }), vscode.workspace.onDidChangeConfiguration((event) => {
        const affectsSelection = event.affectsConfiguration('vscodpresence.selectedStatusItems');
        const affectsServer = event.affectsConfiguration('vscodpresence.enableWebSocket') ||
            event.affectsConfiguration('vscodpresence.websocketPort');
        if (affectsServer) {
            restartWebSocketServerFromConfiguration();
        }
        if (affectsSelection || affectsServer) {
            void broadcastSelectedStatus();
        }
    }));
    // Future collectors can be hooked here if richer state aggregation is added later.
    void broadcastSelectedStatus();
}
function deactivate() {
    stopWebSocketServer();
    disposeGitRepositoryListeners();
}
function getAllVSCodeStatus() {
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
        themeName: vscode.workspace.getConfiguration('workbench').get('colorTheme') ?? null,
        isZenMode: getZenModeState(),
        editingTimeInMinutes: getEditingTimeInMinutes()
    };
}
function startWebSocketServer(port) {
    stopWebSocketServer();
    try {
        webSocketServer = new ws_1.WebSocketServer({ host: '127.0.0.1', port });
        webSocketServer.on('listening', () => {
            const message = `VSCodePresence: WebSocket Server running on ws://127.0.0.1:${port}`;
            console.log(message);
            logInfo(message);
            void broadcastSelectedStatus();
        });
        webSocketServer.on('connection', (socket) => {
            const initialPayload = filterStatusPayload(getAllVSCodeStatus(), getSelectedStatusItems());
            socket.send(JSON.stringify(initialPayload));
        });
        webSocketServer.on('error', (error) => {
            logInfo(`VSCodePresence: WebSocket Server error: ${error.message}`);
        });
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logInfo(`VSCodePresence: Failed to start WebSocket Server: ${message}`);
    }
}
function stopWebSocketServer() {
    if (!webSocketServer) {
        return;
    }
    for (const client of webSocketServer.clients) {
        client.close();
    }
    webSocketServer.close();
    webSocketServer = undefined;
}
function restartWebSocketServerFromConfiguration() {
    const configuration = vscode.workspace.getConfiguration('vscodpresence');
    const enableWebSocket = configuration.get('enableWebSocket', true);
    const port = normalizePort(configuration.get('websocketPort', DEFAULT_WEBSOCKET_PORT));
    if (!enableWebSocket) {
        stopWebSocketServer();
        logInfo('VSCodePresence: WebSocket Server is disabled by configuration.');
        return;
    }
    startWebSocketServer(port);
}
async function broadcastSelectedStatus() {
    if (!webSocketServer) {
        return;
    }
    const payload = filterStatusPayload(getAllVSCodeStatus(), getSelectedStatusItems());
    const message = JSON.stringify(payload);
    for (const client of webSocketServer.clients) {
        if (client.readyState === ws_1.WebSocket.OPEN) {
            client.send(message);
        }
    }
}
function filterStatusPayload(status, selectedItems) {
    const payload = {};
    for (const key of selectedItems) {
        payload[key] = status[key];
    }
    return payload;
}
function getSelectedStatusItems() {
    const configuredItems = vscode.workspace
        .getConfiguration('vscodpresence')
        .get('selectedStatusItems', ALL_STATUS_ITEMS);
    const validItems = configuredItems.filter(isStatusKey);
    return validItems.length > 0 ? validItems : ALL_STATUS_ITEMS;
}
function isStatusKey(value) {
    return ALL_STATUS_ITEMS.includes(value);
}
function trackEditingActivity(event) {
    if (event.contentChanges.length === 0) {
        return;
    }
    const now = Date.now();
    if (lastEditTimestamp > 0 && now - lastEditTimestamp <= EDIT_ACTIVITY_WINDOW_MS) {
        editingElapsedMs += now - lastEditTimestamp;
    }
    lastEditTimestamp = now;
}
function getEditingTimeInMinutes() {
    let total = editingElapsedMs;
    if (lastEditTimestamp > 0) {
        const idleDuration = Date.now() - lastEditTimestamp;
        if (idleDuration <= EDIT_ACTIVITY_WINDOW_MS) {
            total += idleDuration;
        }
    }
    return Number((total / 60_000).toFixed(2));
}
function getAbsoluteDocumentPath(uri) {
    return uri.scheme === 'file' ? uri.fsPath : uri.toString();
}
function getWorkspaceName() {
    const folders = vscode.workspace.workspaceFolders;
    if (folders && folders.length === 1) {
        return folders[0].name;
    }
    if (vscode.workspace.workspaceFile) {
        return path.basename(vscode.workspace.workspaceFile.fsPath, path.extname(vscode.workspace.workspaceFile.fsPath));
    }
    return null;
}
function getOpenEditorsCount() {
    return vscode.window.tabGroups.all.reduce((count, group) => count + group.tabs.length, 0);
}
function getZenModeState() {
    // Zen Mode active state is not exposed through the stable VS Code API today.
    return null;
}
function getGitBranchForUri(uri) {
    if (!gitApi || gitApi.repositories.length === 0) {
        return null;
    }
    const repository = findRepositoryForUri(uri) ?? gitApi.repositories[0];
    return repository.state.HEAD?.name ?? null;
}
function findRepositoryForUri(uri) {
    if (!uri) {
        return undefined;
    }
    const normalizedPath = uri.fsPath.toLowerCase();
    return gitApi?.repositories.find((repository) => normalizedPath.startsWith(repository.rootUri.fsPath.toLowerCase()));
}
async function getGitApi() {
    const extension = vscode.extensions.getExtension('vscode.git');
    if (!extension) {
        return undefined;
    }
    const gitExtension = extension.isActive ? extension.exports : await extension.activate();
    return gitExtension?.enabled ? gitExtension.getAPI(1) : undefined;
}
function registerGitListeners(api) {
    refreshGitRepositoryListeners(api);
    const openRepositoryDisposable = api.onDidOpenRepository(() => {
        refreshGitRepositoryListeners(api);
        void broadcastSelectedStatus();
    });
    const closeRepositoryDisposable = api.onDidCloseRepository(() => {
        refreshGitRepositoryListeners(api);
        void broadcastSelectedStatus();
    });
    return vscode.Disposable.from(openRepositoryDisposable, closeRepositoryDisposable, new vscode.Disposable(() => disposeGitRepositoryListeners()));
}
function refreshGitRepositoryListeners(api) {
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
function disposeGitRepositoryListeners() {
    for (const disposable of gitRepositoryListeners.values()) {
        disposable.dispose();
    }
    gitRepositoryListeners.clear();
}
function normalizePort(port) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return DEFAULT_WEBSOCKET_PORT;
    }
    return port;
}
function logInfo(message) {
    outputChannel?.appendLine(message);
}
//# sourceMappingURL=extension.js.map