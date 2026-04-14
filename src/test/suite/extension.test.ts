import * as assert from 'node:assert';
import * as vscode from 'vscode';
import * as extensionModule from '../../extension';

suite('VSCodePresence', () => {
  test('extension activates', async () => {
    const extension = vscode.extensions.getExtension('vscodepresence.vscodepresence');

    assert.ok(extension);
    await extension?.activate();

    assert.strictEqual(extension?.isActive, true);
  });

  test('normalizePort falls back for invalid values', () => {
    assert.strictEqual(extensionModule.internalApiForTesting.normalizePort(31337), 31337);
    assert.strictEqual(extensionModule.internalApiForTesting.normalizePort(0), 31337);
    assert.strictEqual(extensionModule.internalApiForTesting.normalizePort(70000), 31337);
  });

  test('createStatusMessage wraps filtered payload', () => {
    const status = {
      currentFileName: 'extension.ts',
      currentFilePath: {
        relative: 'src/extension.ts',
        absolute: 'H:/VSCodePresence/VSCodePresence-plugin/src/extension.ts'
      },
      languageId: 'typescript',
      lineNumber: 10,
      columnNumber: 2,
      isDirty: false,
      workspaceName: 'VSCodePresence-plugin',
      workspaceFolders: ['H:/VSCodePresence/VSCodePresence-plugin'],
      gitBranch: 'main',
      isDebugging: false,
      debugType: null,
      openEditorsCount: 1,
      vscodeVersion: '1.100.0',
      themeName: 'Default Dark Modern',
      isZenMode: null,
      editingTimeInMinutes: 1.25
    };

    const message = extensionModule.internalApiForTesting.createStatusMessage(status, [
      'currentFileName',
      'gitBranch'
    ]);

    assert.strictEqual(message.type, 'status');
    assert.strictEqual(message.version, 1);
    assert.deepStrictEqual(message.payload, {
      currentFileName: 'extension.ts',
      gitBranch: 'main'
    });
    assert.ok(Number.isNaN(Date.parse(message.timestamp)) === false);
  });
});