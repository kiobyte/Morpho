// "Convert with Mutabo" in the menu that File Explorer shows for files, for the version from the Microsoft Store. Windows loads
// this into a process of its own, not into File Explorer. The installed version needs no library: it writes a command to the
// registry, which is out of reach for a package.
#include <windows.h>
#include <appmodel.h>
#include <shlwapi.h>
#include <shobjidl.h>
#include <shlobj.h>
#include <new>
#include <string>
#include "known-files.h" // KNOWN_FILES, such as L".png.jpg.", written by build-explorer-menu.mjs

// The same as in build/appxmanifest.xml
static const CLSID MENU = {0x3368d6bd, 0xbbf2, 0x40ac, {0x90, 0xe9, 0x85, 0x1f, 0xcd, 0x19, 0x21, 0x25}};

static HMODULE library;
static long inUse;

/** The folder with Mutabo.exe. The library is in resources\app.asar.unpacked\dist-electron below it. */
static std::wstring programFolder()
{
    std::wstring at(32768, L'\0');
    at.resize(GetModuleFileNameW(library, &at[0], static_cast<DWORD>(at.size())));
    for (int up = 0; up < 4; up++) at.resize(at.find_last_of(L'\\'));
    return at;
}

/** Ask Windows to activate this package's application with the list, also when the app is already running. */
static HRESULT activate(const std::wstring &token)
{
    wchar_t family[PACKAGE_FAMILY_NAME_MAX_LENGTH + 1];
    UINT32 length = ARRAYSIZE(family);
    LONG status = GetCurrentPackageFamilyName(&length, family);
    if (status == APPMODEL_ERROR_NO_PACKAGE)
    {
        // An unpackaged COM host can still identify the installed package by its directory above app\.
        const std::wstring folder = programFolder();
        const std::wstring package = folder.substr(0, folder.find_last_of(L'\\'));
        length = ARRAYSIZE(family);
        status = PackageFamilyNameFromFullName(PathFindFileNameW(package.c_str()), &length, family);
    }
    if (status != ERROR_SUCCESS) return HRESULT_FROM_WIN32(status);

    const std::wstring id = std::wstring(family) + L"!" APPLICATION_ID;
    const std::wstring args = L"--selection=" + token;
    IApplicationActivationManager *manager = nullptr;
    HRESULT hr = CoCreateInstance(CLSID_ApplicationActivationManager, nullptr, CLSCTX_LOCAL_SERVER, IID_PPV_ARGS(&manager));
    if (FAILED(hr)) return hr;
    CoAllowSetForegroundWindow(manager, nullptr);
    DWORD pid = 0;
    hr = manager->ActivateApplication(id.c_str(), args.c_str(), AO_NONE, &pid);
    manager->Release();
    return hr;
}

/** The switch in the settings of Mutabo. */
static std::wstring profile()
{
    PWSTR folder = nullptr;
    if (FAILED(SHGetKnownFolderPath(FOLDERID_RoamingAppData, KF_FLAG_DEFAULT, nullptr, &folder))) return {};
    const std::wstring result = std::wstring(folder) + L"\\Mutabo";
    CoTaskMemFree(folder);
    return result;
}

static bool isTurnedOff()
{
    const std::wstring folder = profile();
    if (folder.empty()) return true;
    if (GetFileAttributesW((folder + L"\\no-explorer-menu").c_str()) != INVALID_FILE_ATTRIBUTES) return true;
    const DWORD error = GetLastError();
    return error != ERROR_FILE_NOT_FOUND && error != ERROR_PATH_NOT_FOUND;
}

// An inaccessible item invalidates the selection. Virtual objects have no filesystem path.
static HRESULT pathAt(IShellItemArray *items, DWORD index, std::wstring &path)
{
    IShellItem *item = nullptr;
    HRESULT hr = items->GetItemAt(index, &item);
    if (FAILED(hr)) return hr;
    SFGAOF attributes = 0;
    hr = item->GetAttributes(SFGAO_FILESYSTEM, &attributes);
    if (SUCCEEDED(hr) && (attributes & SFGAO_FILESYSTEM))
    {
        PWSTR name = nullptr;
        hr = item->GetDisplayName(SIGDN_FILESYSPATH, &name);
        if (SUCCEEDED(hr))
        {
            path = name;
            CoTaskMemFree(name);
        }
    }
    item->Release();
    return hr;
}

static bool isKnown(const std::wstring &path)
{
    std::wstring ending = PathFindExtensionW(path.c_str());
    if (ending.empty()) return false;
    CharLowerW(&ending[0]);
    if (std::wstring(KNOWN_FILES).find(ending + L".") == std::wstring::npos) return false;
    const DWORD attributes = GetFileAttributesW(path.c_str());
    return attributes != INVALID_FILE_ATTRIBUTES && !(attributes & FILE_ATTRIBUTE_DIRECTORY);
}

/** One path on each line. They may be more than fit on a command line. */
static bool writeList(const std::wstring &file, const std::wstring &paths)
{
    HANDLE handle = CreateFileW(file.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (handle == INVALID_HANDLE_VALUE) return false;
    const DWORD bytes = static_cast<DWORD>(paths.size() * sizeof(wchar_t));
    DWORD written = 0;
    const BOOL done = WriteFile(handle, paths.data(), bytes, &written, nullptr);
    CloseHandle(handle);
    if (done && written == bytes) return true;
    DeleteFileW(file.c_str());
    SetLastError(ERROR_WRITE_FAULT);
    return false;
}

class ConvertCommand final : public IExplorerCommand
{
public:
    ConvertCommand() { InterlockedIncrement(&inUse); }

    IFACEMETHODIMP QueryInterface(REFIID wanted, void **out) override
    {
        if (!out) return E_POINTER;
        const bool has = wanted == __uuidof(IUnknown) || wanted == __uuidof(IExplorerCommand);
        *out = has ? static_cast<IExplorerCommand *>(this) : nullptr;
        if (!has) return E_NOINTERFACE;
        AddRef();
        return S_OK;
    }
    IFACEMETHODIMP_(ULONG) AddRef() override { return InterlockedIncrement(&count); }
    IFACEMETHODIMP_(ULONG) Release() override
    {
        const long left = InterlockedDecrement(&count);
        if (left == 0) delete this;
        return left;
    }

    IFACEMETHODIMP GetTitle(IShellItemArray *, PWSTR *title) override
    {
        const bool chinese = PRIMARYLANGID(GetUserDefaultUILanguage()) == LANG_CHINESE;
        return SHStrDupW(chinese ? L"\u7528 Mutabo \u8f6c\u6362" : L"Convert with Mutabo", title); // 用 Mutabo 转换
    }
    IFACEMETHODIMP GetIcon(IShellItemArray *, PWSTR *icon) override { return SHStrDupW((programFolder() + L"\\Mutabo.exe,0").c_str(), icon); }
    IFACEMETHODIMP GetToolTip(IShellItemArray *, PWSTR *tip) override
    {
        *tip = nullptr;
        return E_NOTIMPL;
    }
    IFACEMETHODIMP GetCanonicalName(GUID *name) override
    {
        *name = MENU;
        return S_OK;
    }
    IFACEMETHODIMP GetState(IShellItemArray *items, BOOL, EXPCMDSTATE *state) override
    {
        *state = ECS_HIDDEN;
        DWORD selected = 0;
        if (!items || FAILED(items->GetCount(&selected)) || isTurnedOff()) return S_OK;
        for (DWORD i = 0; i < selected; i++)
        {
            std::wstring path;
            HRESULT hr = pathAt(items, i, path);
            if (FAILED(hr)) return hr;
            if (!isKnown(path)) continue;
            *state = ECS_ENABLED;
            break;
        }
        return S_OK;
    }
    IFACEMETHODIMP Invoke(IShellItemArray *items, IBindCtx *) override
    {
        DWORD selected = 0;
        if (!items || FAILED(items->GetCount(&selected))) return E_INVALIDARG;
        if (isTurnedOff()) return E_ACCESSDENIED;
        std::wstring paths;
        for (DWORD i = 0; i < selected; i++)
        {
            std::wstring path;
            HRESULT itemResult = pathAt(items, i, path);
            if (FAILED(itemResult)) return itemResult;
            if (!isKnown(path)) continue;
            paths += path + L"\n";
            if (paths.size() > 8 * 1024 * 1024 - 64) return HRESULT_FROM_WIN32(ERROR_FILE_TOO_LARGE);
        }
        if (paths.empty()) return S_OK;
        if (isTurnedOff()) return E_ACCESSDENIED;

        GUID guid;
        HRESULT hr = CoCreateGuid(&guid);
        if (FAILED(hr)) return hr;
        wchar_t text[39];
        if (!StringFromGUID2(guid, text, 39)) return E_FAIL;
        const std::wstring token(text + 1, 36);
        const std::wstring root = profile();
        if (root.empty()) return E_ACCESSDENIED;
        const std::wstring folder = root + L"\\ExplorerInbox";
        const int result = SHCreateDirectoryExW(nullptr, folder.c_str(), nullptr);
        if (result != ERROR_SUCCESS && result != ERROR_ALREADY_EXISTS) return HRESULT_FROM_WIN32(result);
        if (GetFileAttributesW(folder.c_str()) & FILE_ATTRIBUTE_REPARSE_POINT) return E_ACCESSDENIED;
        const std::wstring list = folder + L"\\" + token + L".lst";
        if (!writeList(list, L"Mutabo/1 " + token + L"\n" + paths)) return HRESULT_FROM_WIN32(GetLastError());

        hr = activate(token);
        if (FAILED(hr)) DeleteFileW(list.c_str());
        return hr;
    }
    IFACEMETHODIMP GetFlags(EXPCMDFLAGS *flags) override
    {
        *flags = ECF_DEFAULT;
        return S_OK;
    }
    IFACEMETHODIMP EnumSubCommands(IEnumExplorerCommand **commands) override
    {
        *commands = nullptr;
        return E_NOTIMPL;
    }

private:
    ~ConvertCommand() { InterlockedDecrement(&inUse); }
    long count = 1;
};

/** There is only one, and it lives as long as the library. */
class Factory final : public IClassFactory
{
public:
    IFACEMETHODIMP QueryInterface(REFIID wanted, void **out) override
    {
        if (!out) return E_POINTER;
        const bool has = wanted == __uuidof(IUnknown) || wanted == __uuidof(IClassFactory);
        *out = has ? static_cast<IClassFactory *>(this) : nullptr;
        return has ? S_OK : E_NOINTERFACE;
    }
    IFACEMETHODIMP_(ULONG) AddRef() override { return 2; }
    IFACEMETHODIMP_(ULONG) Release() override { return 1; }
    IFACEMETHODIMP CreateInstance(IUnknown *outer, REFIID wanted, void **out) override
    {
        *out = nullptr;
        if (outer) return CLASS_E_NOAGGREGATION;
        ConvertCommand *command = new (std::nothrow) ConvertCommand();
        if (!command) return E_OUTOFMEMORY;
        const HRESULT result = command->QueryInterface(wanted, out);
        command->Release();
        return result;
    }
    IFACEMETHODIMP LockServer(BOOL lock) override
    {
        if (lock) InterlockedIncrement(&inUse);
        else InterlockedDecrement(&inUse);
        return S_OK;
    }
};
static Factory factory;

STDAPI DllGetClassObject(REFCLSID wanted, REFIID as, void **out) { return wanted == MENU ? factory.QueryInterface(as, out) : CLASS_E_CLASSNOTAVAILABLE; }

STDAPI DllCanUnloadNow() { return inUse == 0 ? S_OK : S_FALSE; }

BOOL APIENTRY DllMain(HMODULE module, DWORD reason, LPVOID)
{
    if (reason == DLL_PROCESS_ATTACH)
    {
        library = module;
        DisableThreadLibraryCalls(module);
    }
    return TRUE;
}
