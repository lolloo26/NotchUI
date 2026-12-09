from __future__ import annotations

import asyncio
import ipaddress
import logging
import os
import re
import secrets
import socket
import time
import uuid
from collections.abc import Awaitable, Callable
from contextlib import contextmanager
from pathlib import Path
from typing import Any
from urllib.parse import unquote

import psutil
import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse

from modules.settings import default_config_dir
from modules.shelf import MAX_SHELF_ITEMS, DropShelfController

logger = logging.getLogger(__name__)

UPLOAD_PORT = 8766
SESSION_DURATION_SECONDS = 10 * 60
MAX_UPLOAD_BYTES = 2 * 1024**3
MAX_UPLOAD_FILES = MAX_SHELF_ITEMS
MAX_FILENAME_LENGTH = 255

_INVALID_FILENAME_CHARACTERS = re.compile(r'[\x00-\x1f<>:"/\\|?*]')
_WINDOWS_RESERVED_NAMES = {
    "CON",
    "PRN",
    "AUX",
    "NUL",
    *(f"COM{number}" for number in range(1, 10)),
    *(f"LPT{number}" for number in range(1, 10)),
}

_PHONE_UPLOAD_PAGE = """<!doctype html>
<html lang="it">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>Ricevi dal telefono - NotchUI</title>
  <style>
    :root { font-family: system-ui, sans-serif; color: #172033; background: #f3f5f9; }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 22px 16px 36px; }
    main { max-width: 620px; margin: 0 auto; padding: 22px; border-radius: 18px; background: white; box-shadow: 0 8px 32px #1c2a4418; }
    h1 { margin: 0 0 8px; font-size: 1.45rem; }
    p { color: #536078; line-height: 1.45; }
    input { display: block; width: 100%; margin: 20px 0; padding: 14px; border: 1px solid #ccd3df; border-radius: 12px; background: #f8f9fc; }
    ul { display: grid; gap: 12px; margin: 0; padding: 0; list-style: none; }
    li { padding: 13px; border: 1px solid #e0e5ed; border-radius: 12px; }
    .file-title { overflow-wrap: anywhere; font-weight: 650; }
    .file-status { margin-top: 7px; color: #536078; font-size: .9rem; }
    progress { width: 100%; height: 9px; margin-top: 10px; accent-color: #356ee6; }
    button { margin-top: 9px; padding: 9px 14px; border: 0; border-radius: 9px; color: white; background: #285dcc; font: inherit; }
    button:disabled { opacity: .55; }
    .error { color: #a32626; }
    #expired { display: none; padding: 14px; border-radius: 10px; color: #8a2020; background: #fff0ef; }
  </style>
</head>
<body>
  <main>
    <h1>Ricevi file su NotchUI</h1>
    <p>Scegli foto, video o altri file. Puoi selezionare più elementi; su alcuni telefoni puoi anche usare la fotocamera.</p>
    <div id="expired" role="alert">Questa sessione è scaduta. Avvia una nuova sessione da NotchUI e scansiona il nuovo codice QR.</div>
    <label for="files">Seleziona file dal telefono</label>
    <input id="files" type="file" multiple>
    <label for="camera">Scatta una foto o registra un video</label>
    <input id="camera" type="file" accept="image/*,video/*" capture="environment">
    <ul id="file-list" aria-live="polite"></ul>
  </main>
  <script>
    const picker = document.getElementById('files');
    const camera = document.getElementById('camera');
    const list = document.getElementById('file-list');
    const token = decodeURIComponent(location.pathname.split('/')[2] || '');

    function showExpired() {
      document.getElementById('expired').style.display = 'block';
      picker.disabled = true;
      camera.disabled = true;
    }

    function upload(entry) {
      entry.button.disabled = true;
      entry.status.textContent = 'Caricamento…';
      entry.status.classList.remove('error');
      entry.progress.value = 0;
      const request = new XMLHttpRequest();
      request.open('PUT', '/u/' + encodeURIComponent(token) + '/files');
      request.setRequestHeader('X-File-Name', encodeURIComponent(entry.file.name));
      request.upload.addEventListener('progress', event => {
        if (event.lengthComputable) entry.progress.value = event.loaded / event.total * 100;
      });
      request.addEventListener('load', () => {
        entry.button.disabled = false;
        if (request.status >= 200 && request.status < 300) {
          entry.status.textContent = 'Ricevuto correttamente';
          entry.status.classList.remove('error');
          entry.progress.value = 100;
          entry.button.hidden = true;
          return;
        }
        if (request.status === 404 || request.status === 410) {
          showExpired();
          entry.status.textContent = 'Sessione scaduta o non più valida.';
          entry.button.hidden = true;
        } else {
          let message = 'Invio non riuscito (errore ' + request.status + ').';
          try {
            const body = JSON.parse(request.responseText);
            if (body.detail) message = body.detail;
          } catch (_) {}
          entry.status.textContent = message;
          entry.status.classList.add('error');
          entry.button.hidden = false;
        }
      });
      request.addEventListener('error', () => {
        entry.button.disabled = false;
        entry.status.textContent = 'Connessione interrotta. Controlla la rete e riprova.';
        entry.status.classList.add('error');
        entry.button.hidden = false;
      });
      request.send(entry.file);
    }

    function addSelectedFiles(input) {
      for (const file of input.files || []) {
        const row = document.createElement('li');
        const title = document.createElement('div');
        title.className = 'file-title';
        title.textContent = file.name;
        const status = document.createElement('div');
        status.className = 'file-status';
        status.textContent = 'Pronto per l’invio';
        const progress = document.createElement('progress');
        progress.max = 100;
        progress.value = 0;
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Invia';
        const entry = { file, status, progress, button };
        button.addEventListener('click', () => upload(entry));
        row.append(title, status, progress, button);
        list.append(row);
        upload(entry);
      }
      input.value = '';
    }

    picker.addEventListener('change', () => addSelectedFiles(picker));
    camera.addEventListener('change', () => addSelectedFiles(camera));
  </script>
</body>
</html>
"""

_SESSION_UNAVAILABLE_PAGE = """<!doctype html>
<html lang="it">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sessione non disponibile - NotchUI</title></head>
<body style="font-family:system-ui,sans-serif;max-width:560px;margin:12vh auto;padding:24px;color:#172033">
  <h1>Sessione non disponibile</h1>
  <p>Il collegamento non è valido o la sessione è scaduta. Torna a NotchUI e genera un nuovo codice QR.</p>
</body>
</html>
"""


class PhoneUploadError(Exception):
    pass


class _EmbeddedUvicornServer(uvicorn.Server):
    @contextmanager
    def capture_signals(self):
        yield


class PhoneUploadController:
    def __init__(
        self,
        shelf_controller: DropShelfController,
        broadcast_message: Callable[[dict[str, Any]], Awaitable[None]],
        destination_dir: Path | None = None,
        port: int = UPLOAD_PORT,
        max_upload_bytes: int = MAX_UPLOAD_BYTES,
        max_upload_files: int = MAX_UPLOAD_FILES,
        clock: Callable[[], float] = time.time,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self.shelf_controller = shelf_controller
        self.broadcast_message = broadcast_message
        self.destination_dir = destination_dir or default_config_dir() / "Ricevuti"
        self.port = port
        self.max_upload_bytes = max_upload_bytes
        self.max_upload_files = max_upload_files
        self._clock = clock
        self._sleep = sleep
        self._lock = asyncio.Lock()
        self._transition_lock = asyncio.Lock()
        self._token: str | None = None
        self._expires_at = 0.0
        self._ip_address: str | None = None
        self._local_ips: list[str] = []
        self._completed_files = 0
        self._pending_files = 0
        self._expiration_task: asyncio.Task[None] | None = None
        self._server: _EmbeddedUvicornServer | None = None
        self._server_task: asyncio.Task[None] | None = None
        self._server_socket: socket.socket | None = None
        self._bound_port = port
        self.upload_app = self._create_upload_app()

    @property
    def active(self) -> bool:
        return self._token is not None and self._clock() < self._expires_at

    async def start_session(self) -> dict[str, Any]:
        async with self._transition_lock:
            await self._close_session(expired=False, broadcast=True)

            primary_ip, local_ips = detect_local_ipv4_addresses()
            if primary_ip is None:
                raise PhoneUploadError(
                    "Nessun indirizzo IP di rete locale trovato. Connetti il PC a una rete Wi-Fi o Ethernet e riprova."
                )

            upload_socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            try:
                upload_socket.bind(("0.0.0.0", self.port))
                upload_socket.listen(128)
                upload_socket.setblocking(False)
            except OSError as error:
                upload_socket.close()
                if error.errno in {98, 10048, 10013}:
                    raise PhoneUploadError(
                        "La porta 8766 è già occupata o bloccata. Chiudi l’applicazione che la usa e riprova."
                    ) from error
                raise PhoneUploadError(
                    f"Impossibile avviare il server di ricezione: {error}"
                ) from error

            config = uvicorn.Config(
                self.upload_app,
                host="0.0.0.0",
                port=int(upload_socket.getsockname()[1]),
                lifespan="off",
                log_config=None,
                log_level="warning",
                timeout_graceful_shutdown=2,
            )
            server = _EmbeddedUvicornServer(config)
            token = secrets.token_urlsafe(32)
            server_task = asyncio.create_task(
                server.serve(sockets=[upload_socket]),
                name="phone-upload-server",
            )
            async with self._lock:
                self._server_socket = upload_socket
                self._bound_port = int(upload_socket.getsockname()[1])
                self._token = token
                self._expires_at = self._clock() + SESSION_DURATION_SECONDS
                self._ip_address = primary_ip
                self._local_ips = local_ips
                self._completed_files = 0
                self._pending_files = 0
                self._server = server
                self._server_task = server_task
            try:
                while not server.started:
                    if server_task.done():
                        await server_task
                        raise PhoneUploadError(
                            "Il server di ricezione non è riuscito ad avviarsi."
                        )
                    await asyncio.sleep(0.01)
            except Exception as error:
                await self._close_session(
                    expired=False,
                    broadcast=False,
                    expected_token=token,
                )
                if isinstance(error, PhoneUploadError):
                    raise
                raise PhoneUploadError(
                    "Il server di ricezione non è riuscito ad avviarsi."
                ) from error

            async with self._lock:
                self._expiration_task = asyncio.create_task(
                    self._expire_after(
                        token,
                        max(0.0, self._expires_at - self._clock()),
                    ),
                    name="phone-upload-session-expiration",
                )
                state = self._session_state_locked()
            await self.broadcast_message(
                {"type": "upload_session_opened", "data": state}
            )
            return state

    async def read_session(self, notify: bool = False) -> dict[str, Any]:
        async with self._transition_lock:
            async with self._lock:
                expired_token = (
                    self._token
                    if self._token is not None and self._clock() >= self._expires_at
                    else None
                )
            if expired_token is not None:
                await self._close_session(
                    expired=True,
                    broadcast=True,
                    expected_token=expired_token,
                )
            async with self._lock:
                state = self._session_state_locked()
            if notify:
                await self.broadcast_message(
                    {"type": "upload_session_updated", "data": state}
                )
            return state

    async def close_session(
        self,
        expired: bool = False,
        broadcast: bool = True,
        expected_token: str | None = None,
    ) -> dict[str, Any]:
        async with self._transition_lock:
            return await self._close_session(
                expired=expired,
                broadcast=broadcast,
                expected_token=expected_token,
            )

    async def _close_session(
        self,
        expired: bool,
        broadcast: bool,
        expected_token: str | None = None,
    ) -> dict[str, Any]:
        async with self._lock:
            if expected_token is not None and (
                self._token is None
                or not secrets.compare_digest(self._token, expected_token)
            ):
                return self._session_state_locked()
            if self._token is None:
                return self._session_state_locked()

            self._token = None
            self._expires_at = 0.0
            self._ip_address = None
            expiration_task = self._expiration_task
            server = self._server
            server_task = self._server_task
            server_socket = self._server_socket
            self._expiration_task = None
            self._server = None
            self._server_task = None
            self._server_socket = None
            state = self._session_state_locked()

        if (
            expiration_task is not None
            and expiration_task is not asyncio.current_task()
        ):
            expiration_task.cancel()
            await asyncio.gather(expiration_task, return_exceptions=True)

        if server is not None:
            server.should_exit = True
        if server_task is not None:
            results = await asyncio.gather(server_task, return_exceptions=True)
            if results and isinstance(results[0], BaseException):
                logger.error(
                    "Phone upload server stopped with an error.",
                    exc_info=(
                        type(results[0]),
                        results[0],
                        results[0].__traceback__,
                    ),
                )
        if server_socket is not None:
            server_socket.close()

        if broadcast:
            event_type = "upload_session_expired" if expired else "upload_session_closed"
            await self.broadcast_message({"type": event_type, "data": state})
        return state

    async def is_token_valid(self, token: str) -> bool:
        async with self._lock:
            return (
                self._token is not None
                and secrets.compare_digest(self._token, token)
                and self._clock() < self._expires_at
            )

    async def reserve_upload_slot(self, token: str) -> None:
        if not await self.is_token_valid(token):
            raise HTTPException(status_code=404, detail="Sessione non disponibile.")
        async with self._lock:
            if (
                self._token is None
                or not secrets.compare_digest(self._token, token)
                or self._clock() >= self._expires_at
            ):
                raise HTTPException(status_code=404, detail="Sessione non disponibile.")
            if self._completed_files + self._pending_files >= self.max_upload_files:
                raise HTTPException(
                    status_code=413,
                    detail="La sessione ha raggiunto il limite di file ricevuti.",
                )
            if (
                len(self.shelf_controller.state) + self._pending_files
                >= MAX_SHELF_ITEMS
            ):
                raise HTTPException(
                    status_code=409,
                    detail="La Mensola è piena. Libera spazio prima di ricevere altri file.",
                )
            self._pending_files += 1

    async def finish_upload_slot(self, successful: bool) -> None:
        async with self._lock:
            self._pending_files = max(0, self._pending_files - 1)
            if successful:
                self._completed_files += 1

    def _create_upload_app(self) -> FastAPI:
        upload_app = FastAPI(
            title="NotchUI Phone Upload",
            docs_url=None,
            redoc_url=None,
            openapi_url=None,
        )

        @upload_app.get("/u/{token}", response_class=HTMLResponse)
        async def phone_upload_page(token: str) -> HTMLResponse:
            if not await self.is_token_valid(token):
                return HTMLResponse(_SESSION_UNAVAILABLE_PAGE, status_code=404)
            return HTMLResponse(_PHONE_UPLOAD_PAGE)

        @upload_app.put("/u/{token}/files")
        async def receive_file(token: str, request: Request) -> JSONResponse:
            if not await self.is_token_valid(token):
                raise HTTPException(status_code=404, detail="Sessione non disponibile.")

            encoded_name = request.headers.get("x-file-name", "")
            try:
                original_name = unquote(encoded_name, errors="strict")
            except (UnicodeDecodeError, ValueError) as error:
                raise HTTPException(
                    status_code=400, detail="Nome file non valido."
                ) from error
            filename = sanitize_filename(original_name)

            content_length_header = request.headers.get("content-length")
            if content_length_header is None:
                raise HTTPException(
                    status_code=411, detail="Dimensione del file non specificata."
                )
            try:
                content_length = int(content_length_header)
            except ValueError as error:
                raise HTTPException(
                    status_code=400, detail="Dimensione del file non valida."
                ) from error
            if content_length < 0:
                raise HTTPException(
                    status_code=400, detail="Dimensione del file non valida."
                )
            if content_length > self.max_upload_bytes:
                raise HTTPException(
                    status_code=413,
                    detail="Il file supera il limite consentito di 2 GiB.",
                )

            await self.reserve_upload_slot(token)
            temporary_path: Path | None = None
            final_path: Path | None = None
            committed = False
            successful = False
            try:
                self.destination_dir.mkdir(parents=True, exist_ok=True)
                final_path = reserve_destination_path(self.destination_dir, filename)
                temporary_path = self.destination_dir / f".{uuid.uuid4().hex}.uploading"
                received_bytes = 0
                with temporary_path.open("xb") as temporary_file:
                    async for chunk in request.stream():
                        if not await self.is_token_valid(token):
                            raise HTTPException(
                                status_code=404, detail="Sessione non disponibile."
                            )
                        received_bytes += len(chunk)
                        if received_bytes > self.max_upload_bytes:
                            raise HTTPException(
                                status_code=413,
                                detail="Il file supera il limite consentito di 2 GiB.",
                            )
                        temporary_file.write(chunk)

                if received_bytes != content_length:
                    raise HTTPException(
                        status_code=400,
                        detail="Il trasferimento del file è incompleto.",
                    )
                if not await self.is_token_valid(token):
                    raise HTTPException(
                        status_code=404, detail="Sessione non disponibile."
                    )

                temporary_path.replace(final_path)
                committed = True
                shelf_state, rejected = self.shelf_controller.add([str(final_path)])
                if rejected:
                    raise HTTPException(
                        status_code=500,
                        detail="File ricevuto ma non aggiunto alla Mensola.",
                    )
                await self.broadcast_message(
                    {"type": "shelf_changed", "data": shelf_state}
                )
                await self.broadcast_message(
                    {
                        "type": "file_received",
                        "data": {"name": final_path.name, "path": str(final_path)},
                    }
                )
                successful = True
                return JSONResponse(
                    {
                        "name": final_path.name,
                        "path": str(final_path),
                        "shelf": shelf_state,
                    },
                    status_code=201,
                )
            except HTTPException:
                raise
            except (OSError, ValueError):
                logger.exception("Unable to receive a file from a phone.")
                raise HTTPException(
                    status_code=500,
                    detail="Impossibile salvare il file sul PC.",
                ) from None
            finally:
                if not successful:
                    for path in (temporary_path, final_path if committed else None):
                        if path is not None:
                            try:
                                path.unlink(missing_ok=True)
                            except OSError:
                                logger.exception(
                                    "Unable to remove an incomplete phone upload."
                                )
                    if final_path is not None and not committed:
                        try:
                            final_path.unlink(missing_ok=True)
                        except OSError:
                            logger.exception(
                                "Unable to remove a reserved phone upload filename."
                            )
                await self.finish_upload_slot(successful)

        return upload_app

    async def _expire_after(self, token: str, delay: float) -> None:
        try:
            await self._sleep(delay)
            async with self._lock:
                is_expired = (
                    self._token is not None
                    and secrets.compare_digest(self._token, token)
                    and self._clock() >= self._expires_at
                )
            if is_expired:
                await self.close_session(expired=True, expected_token=token)
        except asyncio.CancelledError:
            raise

    def _session_state_locked(self) -> dict[str, Any]:
        if self._token is None:
            return {
                "active": False,
                "token": None,
                "url": None,
                "expires_at": None,
                "ip": None,
                "local_ips": self._local_ips,
            }
        address = f"http://{self._ip_address}:{self._bound_port}/u/{self._token}"
        return {
            "active": True,
            "token": self._token,
            "url": address,
            "expires_at": self._expires_at,
            "ip": self._ip_address,
            "local_ips": self._local_ips,
        }


def detect_local_ipv4_addresses() -> tuple[str | None, list[str]]:
    detected_ip: str | None = None
    udp_socket = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        udp_socket.connect(("192.0.2.1", 80))
        candidate = str(udp_socket.getsockname()[0])
        if candidate and candidate != "0.0.0.0":
            detected_ip = candidate
    except OSError:
        logger.info("Unable to detect the active LAN address using a UDP route.")
    finally:
        udp_socket.close()

    local_ips: set[str] = set()
    try:
        for addresses in psutil.net_if_addrs().values():
            for address in addresses:
                if address.family != socket.AF_INET:
                    continue
                try:
                    parsed_address = ipaddress.IPv4Address(address.address)
                except ipaddress.AddressValueError:
                    continue
                if not parsed_address.is_loopback and not parsed_address.is_unspecified:
                    local_ips.add(str(parsed_address))
    except (OSError, RuntimeError):
        logger.exception("Unable to enumerate local IPv4 interfaces.")

    if detected_ip is not None:
        local_ips.add(detected_ip)
    sorted_ips = sorted(local_ips)
    if detected_ip is None and sorted_ips:
        detected_ip = sorted_ips[0]
    return detected_ip, sorted_ips


def sanitize_filename(filename: str) -> str:
    basename = filename.replace("\\", "/").rsplit("/", 1)[-1]
    cleaned = _INVALID_FILENAME_CHARACTERS.sub("", basename).strip(" .")
    if not cleaned or cleaned in {".", ".."}:
        cleaned = "file"

    name_part = cleaned.split(".", 1)[0].rstrip(" .").upper()
    if name_part in _WINDOWS_RESERVED_NAMES:
        cleaned = f"_{cleaned}"

    if len(cleaned) > MAX_FILENAME_LENGTH:
        suffix = Path(cleaned).suffix
        if len(suffix) >= MAX_FILENAME_LENGTH:
            cleaned = suffix[:MAX_FILENAME_LENGTH].rstrip(" .")
        else:
            stem = cleaned[: -len(suffix)] if suffix else cleaned
            cleaned = f"{stem[: MAX_FILENAME_LENGTH - len(suffix)]}{suffix}".rstrip(" .")
    return cleaned or "file"


def reserve_destination_path(destination_dir: Path, filename: str) -> Path:
    source = Path(filename)
    stem = source.stem or "file"
    suffix = source.suffix
    for number in range(100_000):
        if number == 0:
            candidate_name = filename
        else:
            collision_suffix = f" ({number})"
            available_stem_length = (
                MAX_FILENAME_LENGTH - len(collision_suffix) - len(suffix)
            )
            if available_stem_length < 1:
                raise OSError("Filename is too long to add a collision suffix.")
            candidate_name = (
                f"{stem[:available_stem_length]}{collision_suffix}{suffix}"
            )
        candidate = destination_dir / candidate_name
        try:
            with candidate.open("xb"):
                return candidate
        except FileExistsError:
            continue
    raise OSError("Unable to allocate a unique destination filename.")
