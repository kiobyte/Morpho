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
static HRESULT activate(const std::wstring &list)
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
    const std::wstring args = L"\"--files=" + list + L"\"";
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
static bool isTurnedOff()
{
    PWSTR folder = nullptr;
    if (FAILED(SHGetKnownFolderPath(FOLDERID_RoamingAppData, KF_FLAG_DEFAULT, nullptr, &folder))) return false;
    const std::wstring sign = std::wstring(folder) + L"\\Mutabo\\no-explorer-menu";
    CoTaskMemFree(folder);
    return GetFileAttributesW(sign.c_str()) != INVALID_FILE_ATTRIBUTES;
}

static std::wstring pathAt(IShellItemArray *items, DWORD index)
{
    std::wstring path;
    IShellItem *item = nullptr;
    if (FAILED(items->GetItemAt(index, &item))) return path;
    PWSTR name = nullptr;
    if (SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &name)))
    {
        path = name;
        CoTaskMemFree(name);
    }
    item->Release();
    return path;
}

static bool isKnown(const std::wstring &path)
{
    std::wstring ending = PathFindExtensionW(path.c_str());
    if (ending.empty()) return false;
    CharLowerW(&ending[0]);
    return std::wstring(KNOWN_FILES).find(ending + L".") != std::wstring::npos;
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
    return done && written == bytes;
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
        // The menu waits for this. Whoever selects more than that many has one of them at the start
        for (DWORD i = 0; i < selected && i < 50; i++)
        {
            if (!isKnown(pathAt(items, i))) continue;
            *state = ECS_ENABLED;
            break;
        }
        return S_OK;
    }
    IFACEMETHODIMP Invoke(IShellItemArray *items, IBindCtx *) override
    {
        DWORD selected = 0;
        if (!items || FAILED(items->GetCount(&selected))) return E_INVALIDARG;
        std::wstring paths;
        for (DWORD i = 0; i < selected; i++)
        {
            const std::wstring path = pathAt(items, i);
            if (!path.empty()) paths += path + L"\n";
        }
        if (paths.empty()) return S_OK;

        wchar_t temp[MAX_PATH + 1];
        if (!GetTempPathW(MAX_PATH + 1, temp)) return HRESULT_FROM_WIN32(GetLastError());
        const std::wstring list = std::wstring(temp) + L"mutabo-files-" + std::to_wstring(GetCurrentProcessId()) + L"-" + std::to_wstring(GetTickCount64()) + L".txt";
        if (!writeList(list, paths)) return HRESULT_FROM_WIN32(GetLastError());

        const HRESULT hr = activate(list);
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
