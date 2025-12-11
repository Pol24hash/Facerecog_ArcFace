from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from typing import Optional, Dict, Set
import asyncio
import httpx

# ---------- CONFIG ----------
API_URL = "http://localhost:8000"  # FastAPI face-recognition backend

app = FastAPI(title="ESP32 Frame Server")

# CORS (dev: allow all, tighten later if you want)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ---------- STATE ----------
latest_frame: Optional[bytes] = None      # last JPEG from ESP32
latest_result: Optional[Dict] = None      # last recognition JSON
browser_clients: Set[WebSocket] = set()
lock = asyncio.Lock()


# ---------- HTTP ROUTES ----------

@app.get("/api/health")
async def health():
    return {"status": "ok"}


@app.get("/frame")
async def get_frame():
    if latest_frame is None:
        return Response(status_code=404, content=b"no frame yet")
    return Response(
        content=latest_frame,
        media_type="image/jpeg",
        headers={"Cache-Control": "no-store"},
    )


@app.get("/status")
async def status():
    """Return last recognition result."""
    return {
        "has_frame": latest_frame is not None,
        "result": latest_result,
    }


# ---------- WEBSOCKET /ws ----------

@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await ws.accept()
    is_browser = False

    try:
        while True:
            msg = await ws.receive()

            # text messages
            if "text" in msg:
                text = msg["text"]
                if text == "browser":
                    is_browser = True
                    async with lock:
                        browser_clients.add(ws)
                # ignore other text
                continue

            # binary messages (JPEG from ESP32)
            if "bytes" in msg:
                frame: bytes = msg["bytes"]
                if not frame:
                    continue

                global latest_frame
                async with lock:
                    latest_frame = frame

                # broadcast to all browsers
                to_remove = []
                async with lock:
                    for client in browser_clients:
                        try:
                            await client.send_bytes(frame)
                        except Exception:
                            to_remove.append(client)
                    for c in to_remove:
                        browser_clients.discard(c)

    except WebSocketDisconnect:
        pass
    finally:
        if is_browser:
            async with lock:
                browser_clients.discard(ws)


# ---------- BACKGROUND RECOGNITION LOOP ----------

async def recognition_loop():
    async with httpx.AsyncClient() as client:
        while True:
            await asyncio.sleep(0.5)  # every 500 ms

            async with lock:
                frame = latest_frame
            if frame is None:
                continue

            files = {"image": ("esp32.jpg", frame, "image/jpeg")}

            try:
                resp = await client.post(f"{API_URL}/recognize", files=files, timeout=10.0)
                resp.raise_for_status()
                data = resp.json()
            except Exception as e:
                print("recognize error:", e)
                continue

            async with lock:
                global latest_result
                latest_result = data


@app.on_event("startup")
async def on_startup():
    asyncio.create_task(recognition_loop())
