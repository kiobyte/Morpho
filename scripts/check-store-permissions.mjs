import assert from 'node:assert/strict';
import { XMLParser, XMLValidator } from 'fast-xml-parser';

// electron-builder supplies capabilities when building the package. Check what Windows actually installed.
export function checkStorePermissions(xml) {
  assert.equal(XMLValidator.validate(xml), true, 'Invalid AppxManifest.xml');
  const { Package: pkg } = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true }).parse(xml);
  assert.deepEqual(pkg.Capabilities, { Capability: { '@_Name': 'runFullTrust' } }, 'Review unexpected package capabilities');
  assert.equal(pkg.Extensions, undefined, 'Review package-level extensions');
  const app = pkg.Applications.Application;
  assert.equal(app['@_Id'], 'Mutabo');
  assert.equal(app['@_EntryPoint'], 'Windows.FullTrustApplication');
  assert.equal(app['@_Executable'], 'app\\Mutabo.exe');
  const extensions = app.Extensions.Extension;
  assert.deepEqual(extensions.map(e => e['@_Category']).sort(), [
    'windows.comServer', 'windows.fileExplorerContextMenus', 'windows.startupTask',
  ], 'Review unexpected app extensions');
  const extension = name => extensions.find(e => e['@_Category'] === name);
  const startup = extension('windows.startupTask');
  assert.equal(startup['@_Executable'], app['@_Executable']);
  assert.equal(startup['@_Parameters'], '--hidden');
  assert.equal(startup.StartupTask['@_TaskId'], 'MutaboStartup');
  assert.equal(startup.StartupTask['@_Enabled'], 'false', 'Login must be opt-in');
  const server = extension('windows.comServer').ComServer.SurrogateServer.Class;
  assert.equal(server['@_Path'], 'app\\resources\\app.asar.unpacked\\dist-electron\\explorer-menu.dll');
  assert.equal(server['@_Id'], '3368d6bd-bbf2-40ac-90e9-851fcd192125');
  const item = extension('windows.fileExplorerContextMenus').FileExplorerContextMenus.ItemType;
  assert.equal(item['@_Type'], '*');
  assert.equal(item.Verb['@_Clsid'], server['@_Id']);
  assert.equal(item.Verb['@_Id'], 'MutaboConvert');
}
