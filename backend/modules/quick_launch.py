from __future__ import annotations

import base64
import hashlib
import json
import logging
import os
import re
import shutil
import subprocess
import webbrowser
import zlib
from pathlib import Path
from typing import Any, TypedDict
from urllib.parse import urlsplit, urlunsplit

from modules.settings import default_config_dir

logger = logging.getLogger(__name__)
MAX_QUICK_LAUNCH_ITEMS = 9
MAX_ICON_BYTES = 256 * 1024
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
APP_PATH_PATTERN = re.compile(r'^\s*"([^"]+\.exe)"|^\s*([^\s,]+\.exe)', re.IGNORECASE)

_EXTRACT_ICONS_SCRIPT = r"""
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$items = [Console]::In.ReadToEnd() | ConvertFrom-Json
$shell = New-Object -ComObject WScript.Shell
$result = @()
foreach ($item in $items) {
    $encoded = $null
    $failed = $false
    try {
        $target = $item.path
        if ([IO.Path]::GetExtension($target).ToLowerInvariant() -eq '.lnk') {
            $target = $shell.CreateShortcut($target).TargetPath
        }
        if ($target -and [IO.File]::Exists($target)) {
            $icon = [Drawing.Icon]::ExtractAssociatedIcon($target)
            if ($icon) {
                $source = $icon.ToBitmap()
                $bitmap = New-Object Drawing.Bitmap(48, 48)
                $graphics = [Drawing.Graphics]::FromImage($bitmap)
                $graphics.DrawImage($source, 0, 0, 48, 48)
                $stream = New-Object IO.MemoryStream
                $bitmap.Save($stream, [Drawing.Imaging.ImageFormat]::Png)
                $encoded = [Convert]::ToBase64String($stream.ToArray())
                $stream.Dispose()
                $graphics.Dispose()
                $bitmap.Dispose()
                $source.Dispose()
                $icon.Dispose()
            }
        }
    } catch {
        $failed = $true
    }
    $result += @{ id = $item.id; icon = $encoded; failed = $failed }
}
ConvertTo-Json -InputObject $result -Compress -Depth 3
"""


class QuickLaunchItem(TypedDict):
    id: str
    type: str
    icon: str
    url: str
    app_id: str
    name: str


class InstalledApplication(TypedDict):
    id: str
    name: str
    icon: str


def normalize_http_url(value: Any) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > 2048:
        raise ValueError("Inserisci un URL valido.")

    value = value.strip()
    parsed = urlsplit(value)
    if parsed.scheme and parsed.scheme.lower() not in {"http", "https"}:
        if re.fullmatch(r"[^:/?#]+:\d+(?:[/?#].*)?", value):
            value = f"https://{value}"
            parsed = urlsplit(value)
        else:
            raise ValueError("Sono consentiti solo link HTTP o HTTPS.")
    if not parsed.scheme:
        value = f"https://{value}"
        parsed = urlsplit(value)
    try:
        port = parsed.port
    except ValueError as error:
        raise ValueError("L'URL contiene una porta non valida.") from error
    if (
        parsed.scheme.lower() not in {"http", "https"}
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or port is not None and not 1 <= port <= 65535
        or any(ord(character) < 32 or ord(character) == 127 for character in value)
    ):
        raise ValueError("Inserisci un URL HTTP o HTTPS valido.")

    return urlunsplit(
        (parsed.scheme.lower(), parsed.netloc, parsed.path, parsed.query, parsed.fragment)
    )


def _validate_icon(value: Any) -> str:
    if value == "":
        return ""
    if not isinstance(value, str) or not value.startswith("data:image/png;base64,"):
        raise ValueError("L'icona deve essere un'immagine PNG.")
    encoded = value.partition(",")[2]
    if len(encoded) > (MAX_ICON_BYTES * 4 // 3) + 8:
        raise ValueError("L'immagine supera la dimensione massima.")
    try:
        image = base64.b64decode(encoded, validate=True)
    except (ValueError, base64.binascii.Error) as error:
        raise ValueError("L'immagine PNG non è valida.") from error
    if len(image) > MAX_ICON_BYTES or len(image) < 45 or not image.startswith(PNG_SIGNATURE):
        raise ValueError("L'immagine PNG non è valida o supera la dimensione massima.")

    width = int.from_bytes(image[16:20], "big")
    height = int.from_bytes(image[20:24], "big")
    if (
        image[12:16] != b"IHDR"
        or not 1 <= width <= 128
        or not 1 <= height <= 128
        or image[24] != 8
        or image[25] not in {2, 6}
        or image[26:29] != b"\x00\x00\x00"
    ):
        raise ValueError("Le icone devono avere dimensioni massime di 128×128 pixel.")
    channels = 3 if image[25] == 2 else 4

    offset = 8
    compressed = bytearray()
    ended = False
    while offset + 12 <= len(image):
        chunk_length = int.from_bytes(image[offset : offset + 4], "big")
        chunk_type = image[offset + 4 : offset + 8]
        end = offset + 12 + chunk_length
        if end > len(image):
            raise ValueError("L'immagine PNG è danneggiata.")
        chunk_data = image[offset + 8 : offset + 8 + chunk_length]
        chunk_crc = int.from_bytes(image[offset + 8 + chunk_length : end], "big")
        if zlib.crc32(chunk_type + chunk_data) & 0xFFFFFFFF != chunk_crc:
            raise ValueError("L'immagine PNG è danneggiata.")
        if chunk_type == b"IDAT":
            compressed.extend(chunk_data)
        if chunk_type == b"IEND":
            ended = chunk_length == 0 and end == len(image)
            break
        offset = end
    if not ended or not compressed:
        raise ValueError("L'immagine PNG è incompleta.")
    try:
        decompressor = zlib.decompressobj()
        pixels = decompressor.decompress(compressed, (width * channels + 1) * height + 1)
    except zlib.error as error:
        raise ValueError("L'immagine PNG è danneggiata.") from error
    if (
        len(pixels) != (width * channels + 1) * height
        or decompressor.unconsumed_tail
        or not decompressor.eof
    ):
        raise ValueError("L'immagine PNG non è valida.")
    if any(pixels[row * (width * channels + 1)] > 4 for row in range(height)):
        raise ValueError("L'immagine PNG non è valida.")
    return value


def _validate_items(value: Any) -> list[QuickLaunchItem]:
    if not isinstance(value, list) or len(value) > MAX_QUICK_LAUNCH_ITEMS:
        raise ValueError("La griglia può contenere al massimo 9 tasti.")

    items: list[QuickLaunchItem] = []
    item_ids: set[str] = set()
    for item in value:
        if not isinstance(item, dict) or item.get("type") not in {"link", "app"}:
            raise ValueError("Ogni tasto deve essere un link o un'applicazione.")
        item_type = item["type"]
        expected = {"id", "type", "icon", "url"} if item_type == "link" else {
            "id",
            "type",
            "icon",
            "app_id",
            "name",
        }
        if set(item) != expected:
            raise ValueError("Il tasto contiene campi non validi.")

        item_id = item["id"]
        if not isinstance(item_id, str) or not 1 <= len(item_id) <= 64:
            raise ValueError("L'identificativo del tasto non è valido.")
        if item_id in item_ids:
            raise ValueError("Gli identificativi dei tasti devono essere univoci.")
        icon = _validate_icon(item["icon"])

        if item_type == "link":
            items.append(
                {"id": item_id, "type": "link", "url": normalize_http_url(item["url"]), "icon": icon}
            )
        else:
            app_id = item["app_id"]
            name = item["name"]
            if not isinstance(app_id, str) or not re.fullmatch(r"app:[0-9a-f]{32}", app_id):
                raise ValueError("L'applicazione selezionata non è valida.")
            if not isinstance(name, str) or not 1 <= len(name) <= 255:
                raise ValueError("Il nome dell'applicazione non è valido.")
            items.append(
                {
                    "id": item_id,
                    "type": "app",
                    "app_id": app_id,
                    "name": name,
                    "icon": icon,
                }
            )
        item_ids.add(item_id)
    return items


class QuickLaunchController:
    def __init__(self, state_path: Path | None = None) -> None:
        self._state_path = state_path or default_config_dir() / "quick-launch.json"
        self._items = self._load_state()

    @property
    def state(self) -> list[QuickLaunchItem]:
        return [item.copy() for item in self._items]

    def update(self, items: Any) -> list[QuickLaunchItem]:
        next_items = _validate_items(items)
        self._save_state(next_items)
        self._items = next_items
        return self.state

    def applications(self) -> list[dict[str, str]]:
        return _installed_applications()

    def open(self, item_id: Any) -> None:
        if not isinstance(item_id, str):
            raise ValueError("Il tasto selezionato non è valido.")
        item = next((entry for entry in self._items if entry["id"] == item_id), None)
        if item is None:
            raise ValueError("Il tasto selezionato non esiste.")

        if item["type"] == "link":
            url = normalize_http_url(item["url"])
            if not webbrowser.open(url):
                raise OSError("Impossibile aprire il link nel browser predefinito.")
            return

        application = next(
            (entry for entry in _installed_application_records() if entry["id"] == item["app_id"]),
            None,
        )
        if application is None:
            raise ValueError("L'applicazione non è più installata o disponibile.")
        _start_application(application["path"])

    def _load_state(self) -> list[QuickLaunchItem]:
        try:
            raw = self._state_path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return []
        except OSError:
            logger.exception("Unable to read quick-launch settings; using an empty grid.")
            return []
        try:
            return _validate_items(json.loads(raw))
        except (json.JSONDecodeError, TypeError, ValueError):
            logger.exception("Saved quick-launch settings are invalid; using an empty grid.")
            return []

    def _save_state(self, items: list[QuickLaunchItem]) -> None:
        temporary_path = self._state_path.with_name(f"{self._state_path.name}.tmp")
        try:
            self._state_path.parent.mkdir(parents=True, exist_ok=True)
            temporary_path.write_text(json.dumps(items, indent=2) + "\n", encoding="utf-8")
            temporary_path.replace(self._state_path)
        except OSError:
            try:
                temporary_path.unlink()
            except FileNotFoundError:
                pass
            logger.exception("Unable to persist quick-launch settings.")
            raise


def _application_id(path: Path) -> str:
    normalized = os.path.normcase(os.path.abspath(path))
    return "app:" + hashlib.sha256(normalized.encode("utf-8")).hexdigest()[:32]


def _start_menu_shortcuts() -> list[Path]:
    roots: list[Path] = []
    app_data = os.environ.get("APPDATA")
    program_data = os.environ.get("PROGRAMDATA")
    if app_data:
        roots.append(Path(app_data) / "Microsoft" / "Windows" / "Start Menu" / "Programs")
    if program_data:
        roots.append(Path(program_data) / "Microsoft" / "Windows" / "Start Menu" / "Programs")

    shortcuts: list[Path] = []
    for root in roots:
        if not root.is_dir():
            continue
        for directory, _, filenames in os.walk(root, onerror=lambda error: logger.warning(
            "Unable to scan a Start Menu folder: %s", error
        )):
            for filename in filenames:
                if filename.lower().endswith(".lnk"):
                    shortcuts.append(Path(directory) / filename)
    return shortcuts


def _registered_app_paths() -> list[Path]:
    if os.name != "nt":
        return []
    import winreg

    paths: list[Path] = []
    roots = (
        winreg.HKEY_CURRENT_USER,
        winreg.HKEY_LOCAL_MACHINE,
    )
    views = (0, getattr(winreg, "KEY_WOW64_32KEY", 0))
    for root in roots:
        for view in views:
            try:
                with winreg.OpenKey(
                    root,
                    r"Software\Microsoft\Windows\CurrentVersion\App Paths",
                    0,
                    winreg.KEY_READ | view,
                ) as key:
                    index = 0
                    while True:
                        try:
                            app_name = winreg.EnumKey(key, index)
                        except OSError:
                            break
                        index += 1
                        if not app_name.lower().endswith(".exe"):
                            continue
                        try:
                            with winreg.OpenKey(key, app_name) as app_key:
                                raw_path, _ = winreg.QueryValueEx(app_key, None)
                        except OSError:
                            continue
                        if not isinstance(raw_path, str):
                            continue
                        match = APP_PATH_PATTERN.match(raw_path)
                        executable = Path(match.group(1) or match.group(2)) if match else None
                        if executable is not None and executable.is_file():
                            paths.append(executable)
            except OSError:
                continue
    return paths


def _registered_uninstall_applications() -> list[tuple[Path, str]]:
    if os.name != "nt":
        return []
    import winreg

    applications: list[tuple[Path, str]] = []
    uninstall_key_path = r"Software\Microsoft\Windows\CurrentVersion\Uninstall"
    views = (0, getattr(winreg, "KEY_WOW64_32KEY", 0))
    for root in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        for view in views:
            try:
                with winreg.OpenKey(root, uninstall_key_path, 0, winreg.KEY_READ | view) as key:
                    index = 0
                    while True:
                        try:
                            subkey_name = winreg.EnumKey(key, index)
                        except OSError:
                            break
                        index += 1
                        try:
                            with winreg.OpenKey(key, subkey_name) as subkey:
                                display_name, _ = winreg.QueryValueEx(subkey, "DisplayName")
                                display_icon, _ = winreg.QueryValueEx(subkey, "DisplayIcon")
                        except OSError:
                            continue
                        if not isinstance(display_name, str) or not display_name.strip():
                            continue
                        if not isinstance(display_icon, str):
                            continue
                        match = APP_PATH_PATTERN.match(display_icon)
                        executable = Path(match.group(1) or match.group(2)) if match else None
                        if executable is not None and executable.is_file():
                            applications.append((executable, display_name.strip()))
            except OSError:
                continue
    return applications


def _installed_application_records() -> list[dict[str, str]]:
    records: dict[str, dict[str, str]] = {}
    sources = [
        *((path, None) for path in _start_menu_shortcuts()),
        *((path, None) for path in _registered_app_paths()),
        *_registered_uninstall_applications(),
    ]
    for path, display_name in sources:
        try:
            if not path.is_file():
                continue
            app_id = _application_id(path)
            application = records.setdefault(
                app_id, {"id": app_id, "name": path.stem, "path": str(path), "icon": ""}
            )
            if display_name:
                application["name"] = display_name
        except OSError:
            logger.debug("Unable to inspect an installed application.", exc_info=True)
    applications = sorted(records.values(), key=lambda app: app["name"].casefold())
    return _add_application_icons(applications[:300])


def _add_application_icons(applications: list[dict[str, str]]) -> list[dict[str, str]]:
    if os.name != "nt" or not applications:
        return applications
    powershell = shutil.which("powershell.exe")
    if powershell is None:
        logger.warning("PowerShell is unavailable; using generic application icons.")
        return applications
    encoded_script = base64.b64encode(_EXTRACT_ICONS_SCRIPT.encode("utf-16le")).decode("ascii")
    payload = [{"id": app["id"], "path": app["path"]} for app in applications]
    try:
        result = subprocess.run(
            [powershell, "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded_script],
            input=json.dumps(payload),
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        if result.returncode != 0:
            logger.warning("Windows application icon extraction failed.")
            return applications
        icons = json.loads(result.stdout)
        if isinstance(icons, dict):
            icons = [icons]
        if not isinstance(icons, list):
            raise ValueError("Invalid icon extraction result.")
        icon_by_id = {
            icon.get("id"): "data:image/png;base64," + icon["icon"]
            for icon in icons
            if isinstance(icon, dict)
            and isinstance(icon.get("id"), str)
            and isinstance(icon.get("icon"), str)
        }
        for application in applications:
            application["icon"] = icon_by_id.get(application["id"], "")
        failures = sum(
            icon.get("failed") is True
            for icon in icons
            if isinstance(icon, dict)
        )
        if failures:
            logger.info(
                "Using generic icons for %d installed applications without extractable icons.",
                failures,
            )
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError, ValueError):
        logger.exception("Unable to retrieve installed application icons.")
    return applications


def _installed_applications() -> list[InstalledApplication]:
    return [
        {"id": app["id"], "name": app["name"], "icon": app["icon"]}
        for app in _installed_application_records()
    ]


def _start_application(path: str) -> None:
    if os.name != "nt":
        raise OSError("L'avvio delle applicazioni è supportato solo su Windows.")
    os.startfile(path)  # type: ignore[attr-defined]
